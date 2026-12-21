import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { FakeDriveBackend } from '../dev/fake-backend';
import { Metrics } from '../metrics';
import { S3Service } from './service';
import {
  buildCanonicalRequest,
  calculateSignatureV4,
  canonicalHeaders,
  canonicalQueryString,
  formatAmzDate,
  sha256Hex,
} from './sigv4';

const CREDENTIALS = { accessKey: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };

let service: S3Service;
let stagingDir: string;

beforeEach(async () => {
  stagingDir = await mkdtemp(path.join(tmpdir(), 's3drive-s3-'));
  service = new S3Service({
    backend: new FakeDriveBackend(),
    credentials: CREDENTIALS,
    stagingDir,
  });
  await service.init();
});

function signedRequest(
  method: string,
  requestPath: string,
  options: { body?: string; headers?: Record<string, string>; secretKey?: string } = {},
): Request {
  const url = new URL(`http://s3.local${requestPath}`);
  const body = options.body === undefined ? new Uint8Array() : new TextEncoder().encode(options.body);
  const amzDate = formatAmzDate(new Date());
  const payloadHash = sha256Hex(body);
  const headers = new Headers({
    host: url.host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    ...options.headers,
  });
  const signedHeaders = [...headers.keys()].sort().join(';');
  const scope = `${amzDate.slice(0, 8)}/us-east-1/s3/aws4_request`;
  const canonicalRequest = buildCanonicalRequest({
    method,
    canonicalUri: url.pathname,
    canonicalQuery: canonicalQueryString(url.search.slice(1)),
    canonicalHeaders: canonicalHeaders(headers, signedHeaders, url),
    signedHeaders,
    payloadHash,
  });
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signature = calculateSignatureV4({
    secretKey: options.secretKey ?? CREDENTIALS.secretKey,
    scope,
    stringToSign,
  });
  headers.set(
    'authorization',
    `AWS4-HMAC-SHA256 Credential=${CREDENTIALS.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  );

  const hasBody = method !== 'GET' && method !== 'HEAD';
  return new Request(url, { method, headers, ...(hasBody ? { body } : {}) });
}

async function errorCode(response: Response): Promise<string> {
  const text = await response.text();
  return /<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? '';
}

describe('S3Service authentication', () => {
  test('rejects unsigned requests', async () => {
    const response = await service.handle(new Request('http://s3.local/'));
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('AccessDenied');
  });

  test('rejects a wrong secret', async () => {
    const response = await service.handle(signedRequest('GET', '/', { secretKey: 'wrong', headers: {} }));
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('SignatureDoesNotMatch');
  });
});

describe('S3Service buckets', () => {
  test('runs the bucket lifecycle', async () => {
    const created = await service.handle(signedRequest('PUT', '/demo'));
    expect(created.status).toBe(200);

    const listed = await service.handle(signedRequest('GET', '/'));
    expect(await listed.text()).toContain('<Name>demo</Name>');

    expect((await service.handle(signedRequest('HEAD', '/demo'))).status).toBe(200);
    expect((await service.handle(signedRequest('PUT', '/demo'))).status).toBe(409);
    expect((await service.handle(signedRequest('DELETE', '/demo'))).status).toBe(204);
    expect((await service.handle(signedRequest('HEAD', '/demo'))).status).toBe(404);
  });

  test('records operation metrics', async () => {
    const metrics = new Metrics({ defaultMetrics: false });
    const instrumented = new S3Service({
      backend: new FakeDriveBackend(),
      credentials: CREDENTIALS,
      stagingDir,
      metrics,
    });
    await instrumented.init();

    await instrumented.handle(signedRequest('PUT', '/demo'));
    await instrumented.handle(signedRequest('GET', '/demo?list-type=2'));
    await instrumented.handle(signedRequest('GET', '/demo/missing.txt'));

    const text = await metrics.render();
    expect(text).toContain('s3drive_s3_requests_total{operation="CreateBucket",status="200"');
    expect(text).toContain('s3drive_s3_requests_total{operation="ListObjectsV2",status="200"');
    expect(text).toContain('s3drive_s3_requests_total{operation="GetObject",status="404"');
  });

  test('validates bucket names', async () => {
    const response = await service.handle(signedRequest('PUT', '/Invalid_Bucket'));
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('InvalidBucketName');
  });
});

describe('S3Service objects', () => {
  beforeEach(async () => {
    await service.handle(signedRequest('PUT', '/demo'));
  });

  test('puts, gets, heads and deletes an object', async () => {
    const put = await service.handle(
      signedRequest('PUT', '/demo/hello.txt', { body: 'hello world', headers: { 'content-type': 'text/plain' } }),
    );
    expect(put.status).toBe(200);
    expect(put.headers.get('etag')).toBe(`"${'5eb63bbbe01eeed093cb22bb8f5acdc3'}"`);

    const get = await service.handle(signedRequest('GET', '/demo/hello.txt'));
    expect(get.status).toBe(200);
    expect(await get.text()).toBe('hello world');
    expect(get.headers.get('content-type')).toBe('text/plain');

    const head = await service.handle(signedRequest('HEAD', '/demo/hello.txt'));
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('11');

    const ranged = await service.handle(signedRequest('GET', '/demo/hello.txt', { headers: { range: 'bytes=6-10' } }));
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe('bytes 6-10/11');
    expect(await ranged.text()).toBe('world');

    expect((await service.handle(signedRequest('DELETE', '/demo/hello.txt'))).status).toBe(204);
    const missing = await service.handle(signedRequest('GET', '/demo/hello.txt'));
    expect(missing.status).toBe(404);
    expect(await errorCode(missing)).toBe('NoSuchKey');
  });

  test('lists objects with prefixes and delimiters', async () => {
    await service.handle(signedRequest('PUT', '/demo/dir/a.txt', { body: 'a' }));
    await service.handle(signedRequest('PUT', '/demo/dir/b.txt', { body: 'b' }));
    await service.handle(signedRequest('PUT', '/demo/top.txt', { body: 't' }));

    const v2 = await service.handle(signedRequest('GET', '/demo?list-type=2&delimiter=/'));
    const v2Body = await v2.text();
    expect(v2Body).toContain('<Key>top.txt</Key>');
    expect(v2Body).toContain('<Prefix>dir/</Prefix>');

    const v1 = await service.handle(signedRequest('GET', '/demo?prefix=dir/'));
    const v1Body = await v1.text();
    expect(v1Body).toContain('<Key>dir/a.txt</Key>');
    expect(v1Body).toContain('<Key>dir/b.txt</Key>');
  });

  test('copies objects', async () => {
    await service.handle(signedRequest('PUT', '/demo/source.txt', { body: 'copy me' }));
    const copy = await service.handle(
      signedRequest('PUT', '/demo/target.txt', { headers: { 'x-amz-copy-source': '/demo/source.txt' } }),
    );
    expect(copy.status).toBe(200);
    expect(await copy.text()).toContain('<CopyObjectResult>');

    const get = await service.handle(signedRequest('GET', '/demo/target.txt'));
    expect(await get.text()).toBe('copy me');
  });

  test('deletes multiple objects', async () => {
    await service.handle(signedRequest('PUT', '/demo/a.txt', { body: 'a' }));
    await service.handle(signedRequest('PUT', '/demo/b.txt', { body: 'b' }));

    const body = '<Delete><Object><Key>a.txt</Key></Object><Object><Key>b.txt</Key></Object></Delete>';
    const response = await service.handle(signedRequest('POST', '/demo?delete', { body }));
    const text = await response.text();
    expect(text).toContain('<Deleted><Key>a.txt</Key></Deleted>');
    expect(text).toContain('<Deleted><Key>b.txt</Key></Deleted>');
  });

  test('runs a multipart upload', async () => {
    const initiated = await service.handle(signedRequest('POST', '/demo/big.bin?uploads'));
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(await initiated.text())?.[1];
    expect(uploadId).toBeDefined();

    const part1 = await service.handle(
      signedRequest('PUT', `/demo/big.bin?partNumber=1&uploadId=${uploadId}`, { body: 'hello ' }),
    );
    expect(part1.status).toBe(200);
    const part2 = await service.handle(
      signedRequest('PUT', `/demo/big.bin?partNumber=2&uploadId=${uploadId}`, { body: 'world' }),
    );
    expect(part2.status).toBe(200);

    const completeBody = `<CompleteMultipartUpload>
      <Part><PartNumber>1</PartNumber><ETag>${part1.headers.get('etag')}</ETag></Part>
      <Part><PartNumber>2</PartNumber><ETag>${part2.headers.get('etag')}</ETag></Part>
    </CompleteMultipartUpload>`;
    const completed = await service.handle(
      signedRequest('POST', `/demo/big.bin?uploadId=${uploadId}`, { body: completeBody }),
    );
    expect(completed.status).toBe(200);
    expect(await completed.text()).toContain('-2"</ETag>');

    const get = await service.handle(signedRequest('GET', '/demo/big.bin'));
    expect(await get.text()).toBe('hello world');
  });
});

afterEach(async () => {
  await rm(stagingDir, { recursive: true, force: true });
});
