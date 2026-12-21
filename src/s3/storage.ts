import type { DriveBackend, DriveEntry, S3Metadata, UploadSource } from '../drive/backend';
import { S3Error } from './errors';

export type KeyedEntry = {
  key: string;
  entry: DriveEntry;
};

export type ListOptions = {
  prefix?: string;
  delimiter?: string;
  maxKeys?: number;
  /** v2 continuation token, opaque. */
  continuationToken?: string;
  /** v1 marker, a plain key. */
  marker?: string;
};

export type ListResult = {
  objects: KeyedEntry[];
  commonPrefixes: string[];
  isTruncated: boolean;
  /** Opaque continuation token for ListObjectsV2. */
  nextToken?: string;
  /** Plain last key of the page, for ListObjects v1's NextMarker. */
  nextKey?: string;
};

export type DeleteMode = 'trash' | 'permanent';

const DEFAULT_MAX_KEYS = 1000;
const MAX_MAX_KEYS = 1000;

export class S3Storage {
  constructor(
    private readonly backend: DriveBackend,
    private readonly deleteMode: DeleteMode = 'trash',
  ) {}

  async init(): Promise<void> {
    await this.backend.init();
  }

  async listBuckets(): Promise<DriveEntry[]> {
    const buckets: DriveEntry[] = [];
    for await (const bucket of this.backend.listBuckets()) {
      buckets.push(bucket);
    }
    return buckets.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async requireBucket(name: string): Promise<DriveEntry> {
    const bucket = await this.backend.getBucket(name);
    if (!bucket) {
      throw S3Error.noSuchBucket(name);
    }
    return bucket;
  }

  async createBucket(name: string): Promise<DriveEntry> {
    const existing = await this.backend.getBucket(name);
    if (existing) {
      throw S3Error.bucketAlreadyOwnedByYou(name);
    }
    return this.backend.createBucket(name);
  }

  async deleteBucket(name: string): Promise<void> {
    const bucket = await this.requireBucket(name);
    for await (const child of this.backend.listChildren(bucket.uid)) {
      if (child) {
        throw S3Error.bucketNotEmpty(name);
      }
    }
    await this.backend.trash(bucket.uid);
  }

  async headBucket(name: string): Promise<DriveEntry> {
    return this.requireBucket(name);
  }

  async listObjects(bucketName: string, options: ListOptions = {}): Promise<ListResult> {
    const bucket = await this.requireBucket(bucketName);
    const prefix = options.prefix ?? '';
    const delimiter = options.delimiter;
    const maxKeys = normalizeMaxKeys(options.maxKeys);
    const startAfter = options.continuationToken
      ? decodeContinuationToken(options.continuationToken)
      : (options.marker ?? '');

    const entries: KeyedEntry[] = [];
    for await (const item of this.walk(bucket, '')) {
      if (!item.key.startsWith(prefix)) {
        continue;
      }
      // Listing inside "dir/" must not include the "dir/" folder marker itself.
      if (prefix !== '' && item.key === prefix && item.entry.type === 'folder') {
        continue;
      }
      entries.push(item);
    }
    entries.sort(byKey);

    const aggregated: { key: string; entry?: DriveEntry }[] = [];
    const seenPrefixes = new Set<string>();
    for (const item of entries) {
      if (delimiter) {
        const rest = item.key.slice(prefix.length);
        const index = rest.indexOf(delimiter);
        if (index !== -1) {
          const commonPrefix = prefix + rest.slice(0, index + delimiter.length);
          if (!seenPrefixes.has(commonPrefix)) {
            seenPrefixes.add(commonPrefix);
            aggregated.push({ key: commonPrefix });
          }
          continue;
        }
      }
      aggregated.push({ key: item.key, entry: item.entry });
    }
    aggregated.sort(byKey);

    const remaining = startAfter ? aggregated.filter((item) => item.key > startAfter) : aggregated;
    const page = remaining.slice(0, maxKeys);
    const isTruncated = remaining.length > maxKeys;
    const last = page.at(-1);

    return {
      objects: page.flatMap((item) => (item.entry ? [{ key: item.key, entry: item.entry }] : [])),
      commonPrefixes: page.filter((item) => !item.entry).map((item) => item.key),
      isTruncated,
      ...(isTruncated && last ? { nextToken: encodeContinuationToken(last.key), nextKey: last.key } : {}),
    };
  }

  async findObject(bucketName: string, key: string): Promise<DriveEntry | undefined> {
    const bucket = await this.requireBucket(bucketName);
    if (key === '' || key.endsWith('/')) {
      return undefined;
    }
    const resolved = await this.resolvePath(bucket, key, false);
    return resolved.entry;
  }

  async putObject(
    bucketName: string,
    key: string,
    source: UploadSource,
    metadata: S3Metadata,
    modificationTime?: Date,
  ): Promise<DriveEntry> {
    const bucket = await this.requireBucket(bucketName);

    if (key.endsWith('/')) {
      const folder = await this.ensureFolderPath(bucket, key);
      return folder;
    }

    const { parent, name, entry } = await this.resolvePath(bucket, key, true);
    if (entry?.type === 'folder') {
      throw new S3Error('InvalidRequest', 409, `A folder already exists at key ${key}`);
    }
    if (entry) {
      return this.backend.uploadRevision(entry.uid, source, metadata, modificationTime);
    }
    return this.backend.uploadFile(parent.uid, name, source, metadata, modificationTime);
  }

  async removeObject(bucketName: string, key: string): Promise<void> {
    const bucket = await this.requireBucket(bucketName);
    if (key.endsWith('/')) {
      const folder = await this.findFolder(bucket, key);
      if (folder) {
        await this.deleteEntry(folder);
      }
      return;
    }
    const resolved = await this.resolvePath(bucket, key, false);
    if (resolved.entry?.type === 'file') {
      await this.deleteEntry(resolved.entry);
    }
  }

  async copyObject(
    sourceBucketName: string,
    sourceKey: string,
    destinationBucketName: string,
    destinationKey: string,
  ): Promise<DriveEntry> {
    const sourceBucket = await this.requireBucket(sourceBucketName);
    const source = await this.findObject(sourceBucketName, sourceKey);
    if (source?.type !== 'file') {
      throw S3Error.noSuchKey(sourceKey);
    }
    void sourceBucket;

    const destinationBucket = await this.requireBucket(destinationBucketName);
    if (destinationKey.endsWith('/')) {
      throw S3Error.invalidArgument('Destination key must not end with a slash');
    }
    const { parent, name, entry } = await this.resolvePath(destinationBucket, destinationKey, true);
    if (entry?.type === 'folder') {
      throw new S3Error('InvalidRequest', 409, `A folder already exists at key ${destinationKey}`);
    }
    if (entry) {
      await this.deleteEntry(entry);
    }
    return this.backend.copy(source.uid, parent.uid, name);
  }

  private async deleteEntry(entry: DriveEntry): Promise<void> {
    if (this.deleteMode === 'permanent') {
      await this.backend.trash(entry.uid);
      await this.backend.deletePermanently(entry.uid);
      return;
    }
    await this.backend.trash(entry.uid);
  }

  private async *walk(parent: DriveEntry, keyPrefix: string): AsyncIterable<KeyedEntry> {
    for await (const child of this.backend.listChildren(parent.uid)) {
      const key = `${keyPrefix}${child.name}`;
      if (child.type === 'folder') {
        yield { key: `${key}/`, entry: child };
        yield* this.walk(child, `${key}/`);
      } else {
        yield { key, entry: child };
      }
    }
  }

  private async ensureFolderPath(bucket: DriveEntry, key: string): Promise<DriveEntry> {
    let parent = bucket;
    for (const segment of key.split('/').filter(Boolean)) {
      const child = await this.backend.getChild(parent.uid, segment);
      if (child) {
        if (child.type !== 'folder') {
          throw new S3Error('InvalidRequest', 409, `A file already exists at ${segment}`);
        }
        parent = child;
      } else {
        parent = await this.backend.createFolder(parent.uid, segment);
      }
    }
    return parent;
  }

  private async findFolder(bucket: DriveEntry, key: string): Promise<DriveEntry | undefined> {
    let parent = bucket;
    for (const segment of key.split('/').filter(Boolean)) {
      const child = await this.backend.getChild(parent.uid, segment);
      if (child?.type !== 'folder') {
        return undefined;
      }
      parent = child;
    }
    return parent;
  }

  private async resolvePath(
    bucket: DriveEntry,
    key: string,
    create: boolean,
  ): Promise<{ parent: DriveEntry; name: string; entry?: DriveEntry }> {
    const segments = key.split('/');
    if (segments.some((segment) => segment === '')) {
      throw S3Error.invalidArgument(`Invalid object key: ${key}`);
    }

    let parent = bucket;
    for (const segment of segments.slice(0, -1)) {
      const child = await this.backend.getChild(parent.uid, segment);
      if (child) {
        if (child.type !== 'folder') {
          throw new S3Error('InvalidRequest', 409, `A file already exists at prefix ${segment}`);
        }
        parent = child;
      } else if (create) {
        parent = await this.backend.createFolder(parent.uid, segment);
      } else {
        return { parent, name: segments.at(-1) ?? '' };
      }
    }

    const name = segments.at(-1) ?? '';
    const entry = await this.backend.getChild(parent.uid, name);
    return { parent, name, ...(entry ? { entry } : {}) };
  }
}

function byKey(a: { key: string }, b: { key: string }): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function normalizeMaxKeys(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_MAX_KEYS;
  }
  return Math.max(0, Math.min(MAX_MAX_KEYS, Math.trunc(value)));
}

export function encodeContinuationToken(key: string): string {
  return Buffer.from(JSON.stringify({ key }), 'utf8').toString('base64url');
}

export function decodeContinuationToken(token: string): string {
  try {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as { key?: unknown };
    if (typeof parsed.key === 'string') {
      return parsed.key;
    }
  } catch {
    // fall through
  }
  throw S3Error.invalidArgument('Invalid continuation token');
}
