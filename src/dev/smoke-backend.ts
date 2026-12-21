import { createHash } from 'node:crypto';

import { FileSessionCredentials } from '../auth/session';
import { loadConfig } from '../config';
import { ProtonDriveBackend } from '../drive/backend';
import { createDriveContext } from '../drive/client';
import { ConsoleLogger } from '../logger';

const config = loadConfig({ ...process.env, S3DRIVE_ROOT: process.env['S3DRIVE_SMOKE_ROOT'] ?? 's3drive-smoke/' });
const logger = new ConsoleLogger(config.logLevel);
const credentials = new FileSessionCredentials(config.sessionPath, logger);
await credentials.load();

if (!credentials.isLoggedIn()) {
  throw new Error(`No Proton session at ${config.sessionPath}. Run "bun run login" first.`);
}

const context = await createDriveContext(config, credentials, logger);
const backend = new ProtonDriveBackend(context.client, config);
await backend.init();

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`FAIL: ${message}`);
  }
  console.log(`PASS: ${message}`);
}

const bucketName = `smoke-${Date.now()}`;
const bucket = await backend.createBucket(bucketName);
check(bucket.type === 'folder', `created bucket ${bucketName}`);

const buckets: string[] = [];
for await (const entry of backend.listBuckets()) {
  buckets.push(entry.name);
}
check(buckets.includes(bucketName), 'bucket appears in listBuckets');

const content = new TextEncoder().encode('hello s3drive');
const etag = createHash('md5').update(content).digest('hex');
const sha1 = createHash('sha1').update(content).digest('hex');

const uploaded = await backend.uploadFile(
  bucket.uid,
  'hello.txt',
  { stream: new Blob([content]).stream(), size: content.byteLength, sha1 },
  { contentType: 'text/plain', etag, userMetadata: { foo: 'bar' } },
  new Date('2026-01-02T03:04:05Z'),
);
check(uploaded.name === 'hello.txt' && uploaded.size === content.byteLength, 'uploaded hello.txt with claimed size');
check(uploaded.metadata.etag === etag, 'ETag round-trips through encrypted metadata');
check(uploaded.metadata.userMetadata?.['foo'] === 'bar', 'user metadata round-trips');

const child = await backend.getChild(bucket.uid, 'hello.txt');
check(child?.uid === uploaded.uid, 'getChild finds the uploaded file');

const downloaded = await new Response(await backend.downloadFile(uploaded.uid)).text();
check(downloaded === 'hello s3drive', 'full download matches');

const ranged = await new Response(await backend.downloadFile(uploaded.uid, { start: 2, end: 5 })).text();
check(ranged === 'llo ', `range download matches (${JSON.stringify(ranged)})`);

const revisionContent = new TextEncoder().encode('hello revision');
const revisionEtag = createHash('md5').update(revisionContent).digest('hex');
const revised = await backend.uploadRevision(
  uploaded.uid,
  { stream: new Blob([revisionContent]).stream(), size: revisionContent.byteLength },
  { contentType: 'text/plain', etag: revisionEtag },
);
check(revised.metadata.etag === revisionEtag, 'new revision carries new ETag');
const afterRevision = await new Response(await backend.downloadFile(uploaded.uid)).text();
check(afterRevision === 'hello revision', 'download returns the latest revision');

const copied = await backend.copy(uploaded.uid, bucket.uid, 'copy.txt');
check(copied.name === 'copy.txt', 'copy + rename created copy.txt');
const copiedContent = await new Response(await backend.downloadFile(copied.uid)).text();
check(copiedContent === 'hello revision', 'copied file has the same content');

await backend.trash(bucket.uid);
console.log('PASS: trashed the smoke bucket');

context.entitiesCache.close();
