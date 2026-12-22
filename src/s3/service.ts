import path from 'node:path';

import { XMLParser } from 'fast-xml-parser';

import type { DriveBackend, DriveEntry, S3Checksums } from '../drive/backend';
import type { Metrics } from '../metrics';
import { checksumsToStore, computeChecksum, contentMd5, md5Base64, requestedChecksums } from './checksum';
import { S3Error } from './errors';
import { applyObjectHeaders, etagOf, metadataFromHeaders } from './metadata';
import { MultipartStore } from './multipart';
import { contentRange, isSatisfiable, parseRange } from './range';
import { type S3Credentials, verifyS3Signature } from './sigv4';
import { fileStream, removeStagedBody, type StagedBody, stageBody, stageStream } from './staging';
import { type DeleteMode, S3Storage } from './storage';
import {
  accessControlPolicyXml,
  completeMultipartXml,
  copyObjectResultXml,
  copyPartResultXml,
  deleteResultXml,
  errorXml,
  initiateMultipartXml,
  listBucketsXml,
  listMultipartUploadsXml,
  listObjectsV1Xml,
  listObjectsV2Xml,
  listPartsXml,
  versioningConfigurationXml,
} from './xml';

export type S3ServiceOptions = {
  backend: DriveBackend;
  credentials: S3Credentials;
  stagingDir: string;
  multipartDir?: string;
  deleteMode?: DeleteMode;
  region?: string;
  ownerId?: string;
  now?: () => Date;
  metrics?: Metrics;
};

type Target = {
  bucket?: string;
  key?: string;
};

type Context = {
  request: Request;
  url: URL;
  target: Target;
  staged?: StagedBody;
  requestId: string;
};

type XmlNode = Record<string, unknown>;

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  // Clients XML-escape ETags as &#34;...&#34;.
  htmlEntities: true,
});

export class S3Service {
  private readonly storage: S3Storage;
  private readonly backend: DriveBackend;
  private readonly multipart: MultipartStore;
  private readonly credentials: S3Credentials;
  private readonly stagingDir: string;
  private readonly region: string;
  private readonly ownerId: string;
  private readonly now: () => Date;
  private readonly metrics?: Metrics;

  constructor(options: S3ServiceOptions) {
    this.backend = options.backend;
    this.storage = new S3Storage(options.backend, options.deleteMode ?? 'trash');
    this.multipart = new MultipartStore(options.multipartDir ?? path.join(options.stagingDir, 'multipart'));
    this.credentials = options.credentials;
    this.stagingDir = options.stagingDir;
    this.region = options.region ?? 'us-east-1';
    this.ownerId = options.ownerId ?? 's3drive';
    this.now = options.now ?? (() => new Date());
    this.metrics = options.metrics;
  }

  async init(): Promise<void> {
    await this.storage.init();
  }

  async handle(request: Request): Promise<Response> {
    const requestId = crypto.randomUUID();
    try {
      const url = new URL(request.url);
      const target = parseTarget(url);
      const staged = await this.maybeStage(request);
      const context: Context = { request, url, target, requestId, ...(staged ? { staged } : {}) };

      try {
        this.authenticate(request, staged);
        return await this.observe(context);
      } finally {
        if (staged) {
          await removeStagedBody(staged);
        }
      }
    } catch (error) {
      if (error instanceof S3Error) {
        return this.errorResponse(error, request, requestId);
      }
      console.error(`[s3drive] request ${requestId} failed`, error);
      return this.errorResponse(S3Error.internalError(), request, requestId);
    }
  }

  private authenticate(request: Request, staged: StagedBody | undefined): void {
    verifyS3Signature(
      { method: request.method, url: new URL(request.url), headers: request.headers },
      this.credentials,
      { now: this.now(), ...(staged ? { payloadSha256: staged.sha256 } : {}) },
    );

    const contentSha = request.headers.get('x-amz-content-sha256');
    if (staged && contentSha && /^[0-9a-f]{64}$/.test(contentSha) && contentSha !== staged.sha256) {
      throw new S3Error(
        'XAmzContentSHA256Mismatch',
        400,
        'The provided x-amz-content-sha256 header does not match the request body.',
      );
    }
  }

  private async maybeStage(request: Request): Promise<StagedBody | undefined> {
    if ((request.method !== 'PUT' && request.method !== 'POST') || !request.body) {
      return undefined;
    }
    const contentSha = request.headers.get('x-amz-content-sha256') ?? '';
    const streaming = contentSha.startsWith('STREAMING-');
    const awsChunked = streaming || (request.headers.get('content-encoding') ?? '').includes('aws-chunked');
    return stageBody(request.body, this.stagingDir, { awsChunked });
  }

  /** Runs the routed operation and records its Prometheus observation. */
  private async observe(context: Context): Promise<Response> {
    const finish = this.metrics?.startS3Request(operationFor(context));
    let status = 'error';
    try {
      const response = await this.route(context);
      status = String(response.status);
      return response;
    } catch (error) {
      if (error instanceof S3Error) {
        status = String(error.status);
      }
      throw error;
    } finally {
      finish?.(status);
    }
  }

  private async route(context: Context): Promise<Response> {
    const { request, url, target } = context;
    const method = request.method.toUpperCase();

    if (!target.bucket) {
      if (method === 'GET') {
        return this.listBuckets(context);
      }
      throw S3Error.methodNotAllowed();
    }

    if (!target.key) {
      if (method === 'PUT') {
        if (url.searchParams.has('versioning') || url.searchParams.has('acl')) {
          throw S3Error.notImplemented('Bucket configuration changes are not supported');
        }
        return this.createBucket(context);
      }
      if (method === 'HEAD') {
        return this.headBucket(context);
      }
      if (method === 'DELETE') {
        return this.deleteBucket(context);
      }
      if (method === 'GET') {
        if (url.searchParams.has('location')) {
          return this.getBucketLocation(context);
        }
        if (url.searchParams.has('versioning')) {
          return this.getBucketVersioning(context);
        }
        if (url.searchParams.has('acl')) {
          return this.getBucketAcl(context);
        }
        if (url.searchParams.has('uploads')) {
          return this.listMultipartUploads(context);
        }
        return this.listObjects(context, url.searchParams.get('list-type') === '2');
      }
      if (method === 'POST' && url.searchParams.has('delete')) {
        return this.deleteObjects(context);
      }
      throw S3Error.methodNotAllowed();
    }

    if (method === 'PUT') {
      if (url.searchParams.has('partNumber') && url.searchParams.has('uploadId')) {
        return request.headers.has('x-amz-copy-source') ? this.uploadPartCopy(context) : this.uploadPart(context);
      }
      if (request.headers.has('x-amz-copy-source')) {
        return this.copyObject(context);
      }
      return this.putObject(context);
    }
    if (method === 'GET') {
      if (url.searchParams.has('uploadId')) {
        return this.listParts(context);
      }
      return this.getObject(context);
    }
    if (method === 'HEAD') {
      return this.headObject(context);
    }
    if (method === 'DELETE') {
      if (url.searchParams.has('uploadId')) {
        return this.abortMultipart(context);
      }
      return this.deleteObject(context);
    }
    if (method === 'POST') {
      if (url.searchParams.has('uploads')) {
        return this.createMultipart(context);
      }
      if (url.searchParams.has('uploadId')) {
        return this.completeMultipart(context);
      }
    }

    throw S3Error.methodNotAllowed();
  }

  // ---------------------------------------------------------------- buckets

  private async listBuckets(context: Context): Promise<Response> {
    const buckets = await this.storage.listBuckets();
    return this.xmlResponse(
      context,
      200,
      listBucketsXml(
        this.ownerId,
        buckets.map((bucket) => ({ name: bucket.name, creationDate: bucket.modificationTime })),
      ),
    );
  }

  private async createBucket(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    validateBucketName(bucket);
    await this.storage.createBucket(bucket);
    return this.emptyResponse(context, 200, { Location: `/${bucket}` });
  }

  private async headBucket(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    await this.storage.headBucket(bucket);
    return this.emptyResponse(context, 200);
  }

  private async deleteBucket(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    await this.storage.deleteBucket(bucket);
    return this.emptyResponse(context, 204);
  }

  private async getBucketLocation(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    await this.storage.headBucket(bucket);
    const body =
      this.region === 'us-east-1'
        ? '<?xml version="1.0" encoding="UTF-8"?>\n<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></LocationConstraint>'
        : `<?xml version="1.0" encoding="UTF-8"?>\n<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${this.region}</LocationConstraint>`;
    return this.xmlResponse(context, 200, body);
  }

  private async getBucketVersioning(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    await this.storage.headBucket(bucket);
    return this.xmlResponse(context, 200, versioningConfigurationXml());
  }

  private async getBucketAcl(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    await this.storage.headBucket(bucket);
    return this.xmlResponse(context, 200, accessControlPolicyXml(this.ownerId));
  }

  private async listObjects(context: Context, v2: boolean): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const params = context.url.searchParams;
    const maxKeys = params.has('max-keys') ? Number(params.get('max-keys')) : undefined;
    const continuationToken = params.get('continuation-token') ?? undefined;
    const startAfter = params.get('start-after') ?? undefined;

    const result = await this.storage.listObjects(bucket, {
      prefix: params.get('prefix') ?? '',
      delimiter: params.get('delimiter') ?? undefined,
      maxKeys,
      continuationToken,
      marker: v2 ? (continuationToken ? undefined : startAfter) : (params.get('marker') ?? undefined),
    });

    const common = {
      bucket,
      prefix: params.get('prefix') ?? '',
      delimiter: params.get('delimiter') ?? undefined,
      maxKeys: maxKeys ?? 1000,
      isTruncated: result.isTruncated,
      objects: result.objects.map((item) => ({
        key: item.key,
        lastModified: item.entry.modificationTime,
        etag: etagOf(item.entry),
        size: item.entry.size,
      })),
      commonPrefixes: result.commonPrefixes,
    };

    if (v2) {
      return this.xmlResponse(
        context,
        200,
        listObjectsV2Xml({
          ...common,
          continuationToken,
          nextContinuationToken: result.nextToken,
          startAfter: startAfter,
        }),
      );
    }

    return this.xmlResponse(
      context,
      200,
      listObjectsV1Xml({
        ...common,
        marker: params.get('marker') ?? undefined,
        nextMarker: result.isTruncated ? result.nextKey : undefined,
      }),
    );
  }

  private async deleteObjects(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    await this.storage.requireBucket(bucket);
    if (!context.staged) {
      throw S3Error.invalidArgument('Missing Delete request body');
    }

    const document = await parseStagedXml(context.staged);
    const deleteNode = document['Delete'] as XmlNode | undefined;
    const objects = asArray(deleteNode?.['Object'] as XmlNode | XmlNode[] | undefined);

    const deleted: string[] = [];
    const errors: { key: string; code: string; message: string }[] = [];
    for (const object of objects) {
      const key = String(object['Key'] ?? '');
      if (!key) {
        continue;
      }
      try {
        await this.storage.removeObject(bucket, key);
        deleted.push(key);
      } catch (error) {
        errors.push({ key, code: 'InternalError', message: error instanceof Error ? error.message : String(error) });
      }
    }

    return this.xmlResponse(context, 200, deleteResultXml(deleted, errors));
  }

  // ---------------------------------------------------------------- objects

  private async putObject(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const key = requireObjectKey(context.target);
    const staged = requireStaged(context);
    const checksums = await this.verifyChecksums(context, staged);
    const metadata = {
      ...metadataFromHeaders(context.request.headers),
      etag: staged.md5,
      ...(Object.keys(checksums).length > 0 ? { checksums } : {}),
    };

    const entry = await this.storage.putObject(
      bucket,
      key,
      { stream: fileStream(staged.path), size: staged.size, sha1: staged.sha1 },
      metadata,
      this.now(),
    );

    return this.emptyResponse(context, 200, { ETag: `"${etagOf(entry)}"` });
  }

  private async getObject(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const key = requireObjectKey(context.target);
    const entry = await this.storage.findObject(bucket, key);
    if (entry?.type !== 'file') {
      throw S3Error.noSuchKey(key);
    }

    const condition = evaluateConditions(context.request.headers, entry);
    if (condition === 'not-modified') {
      return this.notModifiedResponse(context, entry);
    }
    if (condition === 'precondition-failed') {
      throw S3Error.preconditionFailed();
    }

    const range = parseRange(context.request.headers.get('range'), entry.size);
    const headers = new Headers();
    // Checksums cover the whole object, so they cannot be returned with a range.
    applyObjectHeaders(headers, entry, {
      checksumMode: wantsChecksums(context.request.headers) && !range,
    });

    if (range) {
      if (!isSatisfiable(range, entry.size)) {
        headers.set('Content-Range', `bytes */${entry.size}`);
        return new Response(null, { status: 416, headers });
      }
      headers.set('Content-Range', contentRange(range, entry.size));
      headers.set('Content-Length', String((range.end ?? entry.size - 1) - range.start + 1));
    }

    const end = range?.end !== undefined ? range.end : entry.size - 1;
    const stream = await this.backendDownload(entry.uid, range ? { start: range.start, end } : undefined);
    return new Response(stream, { status: range ? 206 : 200, headers });
  }

  private async headObject(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const key = requireObjectKey(context.target);
    const entry = await this.storage.findObject(bucket, key);
    if (entry?.type !== 'file') {
      return this.headMissing(context);
    }
    const condition = evaluateConditions(context.request.headers, entry);
    if (condition === 'not-modified') {
      return this.notModifiedResponse(context, entry);
    }
    if (condition === 'precondition-failed') {
      throw S3Error.preconditionFailed();
    }
    const headers = new Headers();
    applyObjectHeaders(headers, entry, { checksumMode: wantsChecksums(context.request.headers) });
    this.addCommonHeaders(headers, context);
    return new Response(null, { status: 200, headers });
  }

  private async deleteObject(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const key = requireObjectKey(context.target);
    await this.storage.removeObject(bucket, key);
    return this.emptyResponse(context, 204);
  }

  private async copyObject(context: Context): Promise<Response> {
    const destinationBucket = requireBucketName(context.target);
    const destinationKey = requireObjectKey(context.target);
    const source = parseCopySource(context.request.headers.get('x-amz-copy-source') ?? '');
    const directive = (context.request.headers.get('x-amz-metadata-directive') ?? 'COPY').toUpperCase();
    if (directive !== 'COPY' && directive !== 'REPLACE') {
      throw S3Error.invalidArgument(`Invalid x-amz-metadata-directive: ${directive}`);
    }

    const entry = await this.storage.copyObject(source.bucket, source.key, destinationBucket, destinationKey, {
      ...(directive === 'REPLACE' ? { metadata: metadataFromHeaders(context.request.headers) } : {}),
      modificationTime: this.now(),
    });
    return this.xmlResponse(context, 200, copyObjectResultXml(entry.modificationTime, etagOf(entry)));
  }

  // --------------------------------------------------------------- multipart

  private async createMultipart(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const key = requireObjectKey(context.target);
    await this.storage.requireBucket(bucket);

    const metadata = metadataFromHeaders(context.request.headers);
    const uploadId = await this.multipart.create(bucket, key, metadata);
    return this.xmlResponse(context, 200, initiateMultipartXml(bucket, key, uploadId));
  }

  private async uploadPart(context: Context): Promise<Response> {
    requireBucketName(context.target);
    requireObjectKey(context.target);
    const uploadId = context.url.searchParams.get('uploadId') ?? '';
    const partNumber = Number(context.url.searchParams.get('partNumber'));
    const staged = requireStaged(context);
    await this.verifyChecksums(context, staged);

    const part = await this.multipart.putPart(uploadId, partNumber, staged);
    return this.emptyResponse(context, 200, { ETag: `"${part.etag}"` });
  }

  private async uploadPartCopy(context: Context): Promise<Response> {
    requireBucketName(context.target);
    requireObjectKey(context.target);
    const uploadId = context.url.searchParams.get('uploadId') ?? '';
    const partNumber = Number(context.url.searchParams.get('partNumber'));
    const source = parseCopySource(context.request.headers.get('x-amz-copy-source') ?? '');

    const entry = await this.storage.findObject(source.bucket, source.key);
    if (entry?.type !== 'file') {
      throw S3Error.noSuchKey(source.key);
    }

    const rangeHeader = context.request.headers.get('x-amz-copy-source-range');
    let range: { start: number; end: number } | undefined;
    if (rangeHeader) {
      const parsed = parseRange(rangeHeader, entry.size);
      if (!parsed) {
        throw S3Error.invalidArgument('Malformed x-amz-copy-source-range');
      }
      if (!isSatisfiable(parsed, entry.size)) {
        throw S3Error.invalidRange();
      }
      range = { start: parsed.start, end: parsed.end ?? entry.size - 1 };
    }

    const stream = await this.backend.downloadFile(entry.uid, range);
    const staged = await stageStream(stream, this.stagingDir);
    try {
      const part = await this.multipart.putPart(uploadId, partNumber, staged);
      return this.xmlResponse(context, 200, copyPartResultXml(new Date(), part.etag));
    } finally {
      await removeStagedBody(staged);
    }
  }

  private async completeMultipart(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const key = requireObjectKey(context.target);
    const uploadId = context.url.searchParams.get('uploadId') ?? '';
    const staged = requireStaged(context);

    const document = await parseStagedXml(staged);
    const completeNode = document['CompleteMultipartUpload'] as XmlNode | undefined;
    const requestedParts = asArray(completeNode?.['Part'] as XmlNode | XmlNode[] | undefined).map((part) => ({
      partNumber: Number(part['PartNumber']),
      etag: part['ETag'] === undefined ? undefined : String(part['ETag']).replaceAll('"', ''),
    }));

    const completed = await this.multipart.complete(uploadId, requestedParts);
    try {
      const metadata = { ...completed.metadata, etag: completed.etag };
      await this.storage.putObject(
        bucket,
        key,
        {
          stream: Bun.file(completed.path).stream() as ReadableStream<Uint8Array>,
          size: completed.size,
          sha1: completed.sha1,
        },
        metadata,
        this.now(),
      );
    } finally {
      await this.multipart.abort(uploadId);
    }

    return this.xmlResponse(context, 200, completeMultipartXml(`/${bucket}/${key}`, bucket, key, completed.etag));
  }

  private async abortMultipart(context: Context): Promise<Response> {
    requireBucketName(context.target);
    requireObjectKey(context.target);
    const uploadId = context.url.searchParams.get('uploadId') ?? '';
    await this.multipart.abort(uploadId);
    return this.emptyResponse(context, 204);
  }

  private async listParts(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    const key = requireObjectKey(context.target);
    const uploadId = context.url.searchParams.get('uploadId') ?? '';
    const maxParts = Number(context.url.searchParams.get('max-parts') ?? 1000);
    const marker = Number(context.url.searchParams.get('part-number-marker') ?? 0);

    const parts = await this.multipart.listParts(uploadId);
    const filtered = parts.filter((part) => part.partNumber > marker);
    const page = filtered.slice(0, maxParts);
    const next = page.at(-1)?.partNumber ?? 0;

    return this.xmlResponse(
      context,
      200,
      listPartsXml(bucket, key, uploadId, page, maxParts, filtered.length > maxParts, marker, next),
    );
  }

  private async listMultipartUploads(context: Context): Promise<Response> {
    const bucket = requireBucketName(context.target);
    await this.storage.requireBucket(bucket);
    const params = context.url.searchParams;
    const prefix = params.get('prefix') ?? '';
    const keyMarker = params.get('key-marker') ?? '';
    const uploadIdMarker = params.get('upload-id-marker') ?? '';
    const requested = Number(params.get('max-uploads') ?? 1000);
    const maxUploads = Number.isFinite(requested) ? Math.min(1000, Math.max(0, Math.trunc(requested))) : 1000;

    const remaining = (await this.multipart.list(bucket))
      .filter((upload) => upload.key.startsWith(prefix))
      .filter((upload) => upload.key > keyMarker || (upload.key === keyMarker && upload.uploadId > uploadIdMarker));
    const page = remaining.slice(0, maxUploads);
    const isTruncated = remaining.length > maxUploads;
    const last = page.at(-1);

    return this.xmlResponse(
      context,
      200,
      listMultipartUploadsXml({
        bucket,
        prefix,
        keyMarker,
        uploadIdMarker,
        ...(isTruncated && last ? { nextKeyMarker: last.key, nextUploadIdMarker: last.uploadId } : {}),
        maxUploads,
        isTruncated,
        uploads: page.map((upload) => ({
          uploadId: upload.uploadId,
          key: upload.key,
          initiated: upload.createdAt,
        })),
        commonPrefixes: [],
      }),
    );
  }

  // ----------------------------------------------------------------- helpers

  /** Validates checksums and Content-MD5 against the staged body; returns the checksums to store. */
  private async verifyChecksums(context: Context, staged: StagedBody): Promise<S3Checksums> {
    const md5 = contentMd5(context.request.headers);
    if (md5 !== undefined && md5.trim() !== md5Base64(staged.md5)) {
      throw S3Error.badDigest('The Content-MD5 you specified did not match what we received.');
    }

    const requested = requestedChecksums(context.request.headers, staged.trailers);
    for (const { algorithm, value } of requested) {
      const actual = await computeChecksum(algorithm, staged);
      if (actual !== value) {
        throw S3Error.badDigest(`The ${algorithm.toUpperCase()} you specified did not match the calculated checksum.`);
      }
    }
    return checksumsToStore(staged, requested);
  }

  private notModifiedResponse(context: Context, entry: DriveEntry): Response {
    const headers = new Headers({
      ETag: `"${etagOf(entry)}"`,
      'Last-Modified': entry.modificationTime.toUTCString(),
    });
    this.addCommonHeaders(headers, context);
    return new Response(null, { status: 304, headers });
  }

  private async backendDownload(
    uid: string,
    range?: { start: number; end: number },
  ): Promise<ReadableStream<Uint8Array>> {
    return this.backend.downloadFile(uid, range);
  }

  private addCommonHeaders(headers: Headers, context: Context): void {
    headers.set('x-amz-request-id', context.requestId);
    headers.set('x-amz-id-2', context.requestId);
    headers.set('Server', 's3drive');
  }

  private emptyResponse(context: Context, status: number, headers: Record<string, string> = {}): Response {
    const responseHeaders = new Headers(headers);
    this.addCommonHeaders(responseHeaders, context);
    return new Response(null, { status, headers: responseHeaders });
  }

  private xmlResponse(context: Context, status: number, body: string): Response {
    const headers = new Headers({ 'Content-Type': 'application/xml' });
    this.addCommonHeaders(headers, context);
    return new Response(body, { status, headers });
  }

  private headMissing(context: Context): Response {
    const headers = new Headers();
    this.addCommonHeaders(headers, context);
    return new Response(null, { status: 404, headers });
  }

  private errorResponse(error: S3Error, request: Request, requestId: string): Response {
    const headers = new Headers({ 'Content-Type': 'application/xml', ...error.headers });
    headers.set('x-amz-request-id', requestId);
    headers.set('x-amz-id-2', requestId);
    headers.set('Server', 's3drive');
    const resource = new URL(request.url).pathname;
    return new Response(errorXml(error.code, error.message, resource, requestId), { status: error.status, headers });
  }
}

function parseTarget(url: URL): Target {
  const raw = url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname;
  if (raw === '') {
    return {};
  }
  const slash = raw.indexOf('/');
  try {
    if (slash === -1) {
      return { bucket: decodeURIComponent(raw) };
    }
    return { bucket: decodeURIComponent(raw.slice(0, slash)), key: decodeURIComponent(raw.slice(slash + 1)) };
  } catch {
    throw S3Error.invalidArgument('Malformed URL encoding');
  }
}

function requireBucketName(target: Target): string {
  if (!target.bucket) {
    throw S3Error.invalidArgument('Missing bucket name');
  }
  return target.bucket;
}

function requireObjectKey(target: Target): string {
  if (!target.key) {
    throw S3Error.invalidArgument('Missing object key');
  }
  if (Buffer.byteLength(target.key, 'utf8') > 1024) {
    throw S3Error.invalidArgument('Object key exceeds 1024 bytes');
  }
  return target.key;
}

function requireStaged(context: Context): StagedBody {
  if (!context.staged) {
    throw S3Error.invalidArgument('Missing request body');
  }
  return context.staged;
}

function validateBucketName(name: string): void {
  const valid =
    name.length >= 3 &&
    name.length <= 63 &&
    /^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(name) &&
    !name.includes('..') &&
    !/^\d{1,3}(\.\d{1,3}){3}$/.test(name);
  if (!valid) {
    throw S3Error.invalidBucketName(name);
  }
}

type ConditionOutcome = 'not-modified' | 'precondition-failed';

/**
 * RFC 7232 evaluation order: If-Match, If-Unmodified-Since, If-None-Match,
 * If-Modified-Since. Dates are compared at HTTP-date (second) precision.
 */
function evaluateConditions(headers: Headers, entry: DriveEntry): ConditionOutcome | undefined {
  const etag = `"${etagOf(entry)}"`;
  const lastModified = Math.floor(entry.modificationTime.getTime() / 1000) * 1000;

  const ifMatch = headers.get('if-match');
  if (ifMatch !== null && !etagMatches(ifMatch, etag)) {
    return 'precondition-failed';
  }
  if (ifMatch === null) {
    const since = httpDate(headers.get('if-unmodified-since'));
    if (since !== undefined && lastModified > since) {
      return 'precondition-failed';
    }
  }

  const ifNoneMatch = headers.get('if-none-match');
  if (ifNoneMatch !== null && etagMatches(ifNoneMatch, etag)) {
    return 'not-modified';
  }
  if (ifNoneMatch === null) {
    const since = httpDate(headers.get('if-modified-since'));
    if (since !== undefined && lastModified <= since) {
      return 'not-modified';
    }
  }
  return undefined;
}

function etagMatches(header: string, etag: string): boolean {
  return header.split(',').some((part) => {
    const value = part.trim();
    return value === '*' || value.replace(/^W\//, '') === etag;
  });
}

function httpDate(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function wantsChecksums(headers: Headers): boolean {
  return (headers.get('x-amz-checksum-mode') ?? '').toUpperCase() === 'ENABLED';
}

function parseCopySource(value: string): { bucket: string; key: string } {
  if (!value) {
    throw S3Error.invalidArgument('Missing x-amz-copy-source');
  }
  const decoded = decodeURIComponent(value.startsWith('/') ? value.slice(1) : value);
  const slash = decoded.indexOf('/');
  if (slash === -1) {
    throw S3Error.invalidArgument('Invalid x-amz-copy-source');
  }
  return { bucket: decoded.slice(0, slash), key: decoded.slice(slash + 1) };
}

async function parseStagedXml(staged: StagedBody): Promise<XmlNode> {
  const text = await Bun.file(staged.path).text();
  try {
    return xmlParser.parse(text) as XmlNode;
  } catch {
    throw S3Error.invalidArgument('Malformed XML');
  }
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

/** Maps a request to the S3 operation name used as a metric label. */
function operationFor({ request, url, target }: Context): string {
  const method = request.method.toUpperCase();
  const params = url.searchParams;

  if (!target.bucket) {
    return method === 'GET' ? 'ListBuckets' : 'Unknown';
  }
  if (!target.key) {
    if (method === 'PUT') {
      if (params.has('versioning')) return 'PutBucketVersioning';
      if (params.has('acl')) return 'PutBucketAcl';
      return 'CreateBucket';
    }
    if (method === 'HEAD') return 'HeadBucket';
    if (method === 'DELETE') return 'DeleteBucket';
    if (method === 'GET') {
      if (params.has('location')) return 'GetBucketLocation';
      if (params.has('versioning')) return 'GetBucketVersioning';
      if (params.has('acl')) return 'GetBucketAcl';
      if (params.has('uploads')) return 'ListMultipartUploads';
      return params.get('list-type') === '2' ? 'ListObjectsV2' : 'ListObjects';
    }
    if (method === 'POST' && params.has('delete')) return 'DeleteObjects';
    return 'Unknown';
  }
  if (method === 'PUT') {
    if (params.has('partNumber') && params.has('uploadId')) {
      return request.headers.has('x-amz-copy-source') ? 'UploadPartCopy' : 'UploadPart';
    }
    if (request.headers.has('x-amz-copy-source')) return 'CopyObject';
    return 'PutObject';
  }
  if (method === 'GET') {
    return params.has('uploadId') ? 'ListParts' : 'GetObject';
  }
  if (method === 'HEAD') return 'HeadObject';
  if (method === 'DELETE') {
    return params.has('uploadId') ? 'AbortMultipartUpload' : 'DeleteObject';
  }
  if (method === 'POST') {
    if (params.has('uploads')) return 'CreateMultipartUpload';
    if (params.has('uploadId')) return 'CompleteMultipartUpload';
  }
  return 'Unknown';
}
