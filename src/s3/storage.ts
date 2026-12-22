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
  /** Serializes writes per bucket/key so retries cannot create competing drafts. */
  private readonly keyLocks = new Map<string, Promise<unknown>>();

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

    if (maxKeys === 0) {
      return toListResult([], maxKeys);
    }

    // Resolve the prefix once so listings only visit the matching subtree
    // instead of walking the whole bucket.
    const start = await this.resolveListStart(bucket, prefix);
    if (!start) {
      return toListResult([], maxKeys);
    }

    if (delimiter === '/') {
      return this.listLevel(start.folder, start.keyPrefix, prefix, maxKeys, startAfter);
    }

    const entries: { key: string; entry?: DriveEntry }[] = [];
    const seen = new Set<string>();
    // With a delimiter the marker applies to the aggregated keys, so the walk
    // cannot prune on it; with no delimiter it can.
    const walkMarker = delimiter ? '' : startAfter;
    const filter = prefix.startsWith(start.keyPrefix) ? prefix.slice(start.keyPrefix.length) : '';

    for await (const item of this.walk(start.folder, start.keyPrefix, filter, walkMarker)) {
      if (!item.key.startsWith(prefix)) {
        continue;
      }
      let key = item.key;
      let entry: DriveEntry | undefined = item.entry;
      if (delimiter) {
        const rest = item.key.slice(prefix.length);
        const index = rest.indexOf(delimiter);
        if (index !== -1) {
          key = prefix + rest.slice(0, index + delimiter.length);
          entry = undefined;
        }
      }
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (key <= startAfter) {
        continue;
      }
      entries.push(entry ? { key, entry } : { key });
      if (entries.length > maxKeys) {
        break;
      }
    }

    return toListResult(entries, maxKeys);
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
    return this.withKeyLock(`${bucketName}/${key}`, async () => {
      const bucket = await this.requireBucket(bucketName);

      if (key.endsWith('/')) {
        return this.ensureFolderPath(bucket, key);
      }

      const { parent, name, entry } = await this.resolvePath(bucket, key, true);
      if (entry?.type === 'folder') {
        throw new S3Error('InvalidRequest', 409, `A folder already exists at key ${key}`);
      }
      if (entry) {
        return this.backend.uploadRevision(entry.uid, source, metadata, modificationTime);
      }
      return this.backend.uploadFile(parent.uid, name, source, metadata, modificationTime);
    });
  }

  private async withKeyLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.keyLocks.get(key) ?? Promise.resolve();
    const result = previous.then(action, action);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.keyLocks.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.keyLocks.get(key) === tail) {
        this.keyLocks.delete(key);
      }
    }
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

  /**
   * Copies an object. With `metadata` the content is re-uploaded with that
   * metadata (S3's `x-amz-metadata-directive: REPLACE`), keeping the source
   * ETag; without it Proton's server-side copy keeps the source metadata.
   */
  async copyObject(
    sourceBucketName: string,
    sourceKey: string,
    destinationBucketName: string,
    destinationKey: string,
    options: { metadata?: S3Metadata; modificationTime?: Date } = {},
  ): Promise<DriveEntry> {
    const source = await this.findObject(sourceBucketName, sourceKey);
    if (source?.type !== 'file') {
      throw S3Error.noSuchKey(sourceKey);
    }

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

    if (!options.metadata) {
      return this.backend.copy(source.uid, parent.uid, name);
    }

    const metadata = {
      ...options.metadata,
      ...(source.metadata.etag ? { etag: source.metadata.etag } : {}),
    };
    return this.backend.uploadFile(
      parent.uid,
      name,
      { stream: await this.backend.downloadFile(source.uid), size: source.size },
      metadata,
      options.modificationTime,
    );
  }

  private async deleteEntry(entry: DriveEntry): Promise<void> {
    if (this.deleteMode === 'permanent') {
      await this.backend.trash(entry.uid);
      await this.backend.deletePermanently(entry.uid);
      return;
    }
    await this.backend.trash(entry.uid);
  }

  /**
   * Walks the subtree below `folder` in lexicographic key order.
   *
   * `filter` is the part of the requested prefix that is not covered by
   * `keyPrefix` yet; it prunes folders that cannot match. `marker` prunes
   * everything that is not after the given key (S3 marker semantics).
   */
  private async *walk(
    folder: DriveEntry,
    keyPrefix: string,
    filter: string,
    marker: string,
  ): AsyncIterable<KeyedEntry> {
    const children: DriveEntry[] = [];
    for await (const child of this.backend.listChildren(folder.uid)) {
      children.push(child);
    }
    // Sort by the emitted key: a folder "a" is "a/" and sorts after "a.txt".
    children.sort((a, b) => byKey({ key: entryKey('', a) }, { key: entryKey('', b) }));

    for (const child of children) {
      const isFolder = child.type === 'folder';
      const base = `${keyPrefix}${child.name}`;
      const key = isFolder ? `${base}/` : base;
      const relative = isFolder ? `${child.name}/` : child.name;

      let childFilter = filter;
      if (filter !== '') {
        if (relative.startsWith(filter)) {
          childFilter = '';
        } else if (isFolder && filter.startsWith(relative)) {
          childFilter = filter.slice(relative.length);
        } else {
          continue;
        }
      }

      let childMarker = marker;
      if (marker !== '') {
        if (key > marker) {
          // Everything below this key is after the marker as well.
          childMarker = '';
        } else if (!isFolder || !marker.startsWith(key)) {
          continue;
        }
      }

      if (isFolder) {
        if (key > marker) {
          yield { key, entry: child };
        }
        yield* this.walk(child, `${base}/`, childFilter, childMarker);
      } else if (key > marker) {
        yield { key, entry: child };
      }
    }
  }

  /** Lists one folder level; used when the delimiter is "/". */
  private async listLevel(
    folder: DriveEntry,
    keyPrefix: string,
    prefix: string,
    maxKeys: number,
    startAfter: string,
  ): Promise<ListResult> {
    const items: { key: string; entry?: DriveEntry }[] = [];
    for await (const child of this.backend.listChildren(folder.uid)) {
      const key = entryKey(keyPrefix, child);
      if (!key.startsWith(prefix)) {
        continue;
      }
      items.push(child.type === 'folder' ? { key } : { key, entry: child });
    }
    items.sort(byKey);
    const remaining = startAfter ? items.filter((item) => item.key > startAfter) : items;
    return toListResult(remaining, maxKeys);
  }

  /** Resolves the deepest existing folder that contains the prefix. */
  private async resolveListStart(
    bucket: DriveEntry,
    prefix: string,
  ): Promise<{ folder: DriveEntry; keyPrefix: string } | undefined> {
    const segments = prefix.split('/').filter(Boolean);
    const folderSegments = prefix.endsWith('/') ? segments : segments.slice(0, -1);

    let folder = bucket;
    for (const segment of folderSegments) {
      const child = await this.backend.getChild(folder.uid, segment);
      if (child?.type !== 'folder') {
        return undefined;
      }
      folder = child;
    }

    return { folder, keyPrefix: folderSegments.length > 0 ? `${folderSegments.join('/')}/` : '' };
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
        parent = await this.createFolderIfMissing(parent, segment);
      }
    }
    return parent;
  }

  /** Creates a folder, tolerating another request creating it concurrently. */
  private async createFolderIfMissing(parent: DriveEntry, name: string): Promise<DriveEntry> {
    return this.withKeyLock(`folder:${parent.uid}/${name}`, async () => {
      const existing = await this.backend.getChild(parent.uid, name);
      if (existing?.type === 'folder') {
        return existing;
      }
      try {
        return await this.backend.createFolder(parent.uid, name);
      } catch (error) {
        // An external writer may have created it meanwhile.
        const raced = await this.backend.getChild(parent.uid, name);
        if (raced?.type === 'folder') {
          return raced;
        }
        throw error;
      }
    });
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
        parent = await this.createFolderIfMissing(parent, segment);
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

function entryKey(keyPrefix: string, entry: DriveEntry): string {
  return `${keyPrefix}${entry.name}${entry.type === 'folder' ? '/' : ''}`;
}

function toListResult(items: { key: string; entry?: DriveEntry }[], maxKeys: number): ListResult {
  const page = items.slice(0, maxKeys);
  const isTruncated = items.length > maxKeys;
  const last = page.at(-1);

  return {
    objects: page.flatMap((item) => (item.entry ? [{ key: item.key, entry: item.entry }] : [])),
    commonPrefixes: page.filter((item) => !item.entry).map((item) => item.key),
    isTruncated,
    ...(isTruncated && last ? { nextToken: encodeContinuationToken(last.key), nextKey: last.key } : {}),
  };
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
