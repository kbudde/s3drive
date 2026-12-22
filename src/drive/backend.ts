import { type NodeEntity, NodeType, type ProtonDriveClient } from '@protontech/drive-sdk';

import type { AppConfig } from '../config';

export type EntryType = 'file' | 'folder';

/** Checksums persisted with an object and returned in checksum mode. */
export type S3Checksums = {
  crc32?: string;
  crc32c?: string;
  sha1?: string;
  sha256?: string;
};

/** S3 metadata persisted in the revision's encrypted additional metadata. */
export type S3Metadata = {
  etag?: string;
  checksums?: S3Checksums;
  contentType?: string;
  contentEncoding?: string;
  contentDisposition?: string;
  contentLanguage?: string;
  cacheControl?: string;
  expires?: string;
  userMetadata?: Record<string, string>;
};

export type DriveEntry = {
  uid: string;
  parentUid?: string;
  name: string;
  type: EntryType;
  size: number;
  modificationTime: Date;
  mediaType?: string;
  metadata: S3Metadata;
};

export type UploadSource = {
  stream: ReadableStream<Uint8Array>;
  size: number;
  sha1?: string;
};

export type ByteRange = {
  start: number;
  end: number;
};

/**
 * Storage operations the S3 layer needs. Implemented by Proton Drive in
 * production and by an in-memory fake in tests.
 */
export interface DriveBackend {
  /** Resolves (and creates) the configured root path. */
  init(): Promise<void>;
  getRootUid(): string;

  listBuckets(signal?: AbortSignal): AsyncIterable<DriveEntry>;
  getBucket(name: string): Promise<DriveEntry | undefined>;
  createBucket(name: string): Promise<DriveEntry>;
  deleteBucket(name: string): Promise<void>;

  listChildren(parentUid: string, signal?: AbortSignal): AsyncIterable<DriveEntry>;
  getChild(parentUid: string, name: string): Promise<DriveEntry | undefined>;
  getNode(uid: string): Promise<DriveEntry | undefined>;
  createFolder(parentUid: string, name: string): Promise<DriveEntry>;
  uploadFile(
    parentUid: string,
    name: string,
    source: UploadSource,
    metadata: S3Metadata,
    modificationTime?: Date,
  ): Promise<DriveEntry>;
  uploadRevision(
    nodeUid: string,
    source: UploadSource,
    metadata: S3Metadata,
    modificationTime?: Date,
  ): Promise<DriveEntry>;
  downloadFile(nodeUid: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>>;
  trash(uid: string): Promise<void>;
  deletePermanently(uid: string): Promise<void>;
  copy(uid: string, newParentUid: string, newName?: string): Promise<DriveEntry>;
  rename(uid: string, name: string): Promise<DriveEntry>;
}

export class ProtonDriveBackend implements DriveBackend {
  private rootUid = '';

  constructor(
    private readonly client: ProtonDriveClient,
    private readonly config: AppConfig,
  ) {}

  async init(): Promise<void> {
    const myFiles = await this.client.getMyFilesRootFolder();
    let parentUid = myFiles.uid;

    for (const segment of this.config.root.split('/').filter(Boolean)) {
      const existing = await this.getChild(parentUid, segment);
      if (existing) {
        if (existing.type !== 'folder') {
          throw new Error(`Root path segment is not a folder: ${segment}`);
        }
        parentUid = existing.uid;
        continue;
      }
      const created = await this.client.createFolder(parentUid, segment);
      parentUid = created.uid;
    }

    this.rootUid = parentUid;
  }

  getRootUid(): string {
    if (!this.rootUid) {
      throw new Error('DriveBackend.init() has not been called');
    }
    return this.rootUid;
  }

  async *listBuckets(signal?: AbortSignal): AsyncIterable<DriveEntry> {
    for await (const entry of this.listChildren(this.getRootUid(), signal)) {
      if (entry.type === 'folder') {
        yield entry;
      }
    }
  }

  async getBucket(name: string): Promise<DriveEntry | undefined> {
    const entry = await this.getChild(this.getRootUid(), name);
    return entry?.type === 'folder' ? entry : undefined;
  }

  async createBucket(name: string): Promise<DriveEntry> {
    return this.createFolder(this.getRootUid(), name);
  }

  async deleteBucket(name: string): Promise<void> {
    const bucket = await this.getBucket(name);
    if (!bucket) {
      return;
    }
    await this.trash(bucket.uid);
  }

  async *listChildren(parentUid: string, signal?: AbortSignal): AsyncIterable<DriveEntry> {
    for await (const node of this.client.iterateFolderChildren(parentUid, undefined, signal)) {
      yield toDriveEntry(node);
    }
  }

  async getChild(parentUid: string, name: string): Promise<DriveEntry | undefined> {
    for await (const node of this.client.iterateFolderChildren(parentUid)) {
      if (node.name.ok && node.name.value === name) {
        return toDriveEntry(node);
      }
    }
    return undefined;
  }

  async getNode(uid: string): Promise<DriveEntry | undefined> {
    try {
      return toDriveEntry(await this.client.getNode(uid));
    } catch {
      return undefined;
    }
  }

  async createFolder(parentUid: string, name: string): Promise<DriveEntry> {
    return toDriveEntry(await this.client.createFolder(parentUid, name));
  }

  async uploadFile(
    parentUid: string,
    name: string,
    source: UploadSource,
    metadata: S3Metadata,
    modificationTime?: Date,
  ): Promise<DriveEntry> {
    const uploader = await this.client.getFileUploader(
      parentUid,
      name,
      toUploadMetadata(source, metadata, modificationTime),
    );
    const controller = await uploader.uploadFromStream(source.stream, []);
    const { nodeUid } = await controller.completion();
    return toDriveEntry(await this.client.getNode(nodeUid));
  }

  async uploadRevision(
    nodeUid: string,
    source: UploadSource,
    metadata: S3Metadata,
    modificationTime?: Date,
  ): Promise<DriveEntry> {
    const uploader = await this.client.getFileRevisionUploader(
      nodeUid,
      toUploadMetadata(source, metadata, modificationTime),
    );
    const controller = await uploader.uploadFromStream(source.stream, []);
    await controller.completion();
    return toDriveEntry(await this.client.getNode(nodeUid));
  }

  async downloadFile(nodeUid: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const downloader = await this.client.getFileDownloader(nodeUid);

    if (!range) {
      const transform = new TransformStream<Uint8Array, Uint8Array>();
      const controller = downloader.downloadToStream(transform.writable);
      // The SDK releases its writer but never closes the stream, so the
      // readable side has to be closed (or errored) here.
      void controller
        .completion()
        .then(() => transform.writable.close().catch(() => undefined))
        .catch((error: unknown) => {
          void transform.writable.abort(error).catch(() => undefined);
        });
      return transform.readable;
    }

    const stream = downloader.getSeekableStream();
    await stream.seek(range.start);
    let remaining = range.end - range.start + 1;

    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (remaining <= 0) {
          controller.close();
          return;
        }
        const { value, done } = await stream.read(Math.min(256 * 1024, remaining));
        if (done || !value) {
          controller.close();
          return;
        }
        remaining -= value.byteLength;
        controller.enqueue(value);
      },
    });
  }

  async trash(uid: string): Promise<void> {
    for await (const result of this.client.trashNodes([uid])) {
      if (!result.ok) {
        throw result.error;
      }
    }
  }

  async deletePermanently(uid: string): Promise<void> {
    for await (const result of this.client.deleteNodes([uid])) {
      if (!result.ok) {
        throw result.error;
      }
    }
  }

  async copy(uid: string, newParentUid: string, newName?: string): Promise<DriveEntry> {
    let newUid: string | undefined;
    const items = newName ? [{ uid, name: newName }] : [uid];
    for await (const result of this.client.copyNodes(items, newParentUid)) {
      if (!result.ok) {
        throw result.error;
      }
      newUid = result.newUid;
    }
    if (!newUid) {
      throw new Error(`Copy did not return a new node for ${uid}`);
    }
    return toDriveEntry(await this.client.getNode(newUid));
  }

  async rename(uid: string, name: string): Promise<DriveEntry> {
    return toDriveEntry(await this.client.renameNode(uid, name));
  }
}

function toUploadMetadata(source: UploadSource, metadata: S3Metadata, modificationTime?: Date) {
  return {
    mediaType: metadata.contentType ?? 'application/octet-stream',
    expectedSize: source.size,
    ...(source.sha1 ? { expectedSha1: source.sha1 } : {}),
    ...(modificationTime ? { modificationTime } : {}),
    additionalMetadata: { s3: metadata },
  };
}

function toDriveEntry(node: NodeEntity): DriveEntry {
  const name = node.name.ok ? node.name.value : '';
  const revision = node.activeRevision;
  const metadata = extractS3Metadata(revision?.claimedAdditionalMetadata);

  return {
    uid: node.uid,
    ...(node.parentUid ? { parentUid: node.parentUid } : {}),
    name,
    type: node.type === NodeType.Folder ? 'folder' : 'file',
    size: revision?.claimedSize ?? 0,
    modificationTime: revision?.claimedModificationTime ?? node.modificationTime,
    ...(node.mediaType ? { mediaType: node.mediaType } : {}),
    metadata: {
      ...metadata,
      ...(metadata.etag === undefined && revision?.claimedDigests?.sha1 ? { etag: revision.claimedDigests.sha1 } : {}),
    },
  };
}

function extractS3Metadata(value: object | undefined): S3Metadata {
  if (!value || typeof value !== 'object' || !('s3' in value)) {
    return {};
  }
  const s3 = (value as { s3?: unknown }).s3;
  if (!s3 || typeof s3 !== 'object') {
    return {};
  }
  return s3 as S3Metadata;
}
