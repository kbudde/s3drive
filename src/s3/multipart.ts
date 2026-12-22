import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { S3Metadata } from '../drive/backend';
import { S3Error } from './errors';

export type MultipartMeta = {
  bucket: string;
  key: string;
  metadata: S3Metadata;
  createdAt: string;
};

export type PartInfo = {
  partNumber: number;
  etag: string;
  size: number;
  lastModified: Date;
};

export type UploadInfo = {
  uploadId: string;
  bucket: string;
  key: string;
  createdAt: Date;
};

type StoredPart = {
  etag: string;
  size: number;
  lastModified: string;
};

export type CompletedMultipart = {
  path: string;
  size: number;
  etag: string;
  sha1: string;
  bucket: string;
  key: string;
  metadata: S3Metadata;
};

/**
 * Filesystem-backed multipart upload state. Lives on the PVC so uploads
 * survive a pod restart.
 */
export class MultipartStore {
  private readonly locks = new Map<string, Promise<void>>();

  constructor(private readonly directory: string) {}

  async create(bucket: string, key: string, metadata: S3Metadata): Promise<string> {
    const uploadId = crypto.randomUUID();
    const directory = this.uploadDirectory(uploadId);
    await mkdir(directory, { recursive: true });
    const meta: MultipartMeta = { bucket, key, metadata, createdAt: new Date().toISOString() };
    await writeFile(this.metaPath(uploadId), JSON.stringify(meta));
    await writeFile(this.partsPath(uploadId), JSON.stringify({}));
    return uploadId;
  }

  async getMeta(uploadId: string): Promise<MultipartMeta> {
    try {
      return JSON.parse(await readFile(this.metaPath(uploadId), 'utf8')) as MultipartMeta;
    } catch {
      throw noSuchUpload();
    }
  }

  async putPart(
    uploadId: string,
    partNumber: number,
    staged: { path: string; size: number; md5: string },
  ): Promise<PartInfo> {
    await this.getMeta(uploadId);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw S3Error.invalidArgument(`Invalid part number: ${partNumber}`);
    }

    await rename(staged.path, this.partPath(uploadId, partNumber));

    return this.withLock(uploadId, async () => {
      const parts = await this.readParts(uploadId);
      const lastModified = new Date();
      parts[partNumber] = { etag: staged.md5, size: staged.size, lastModified: lastModified.toISOString() };
      await this.writeParts(uploadId, parts);
      return { partNumber, etag: staged.md5, size: staged.size, lastModified };
    });
  }

  /** In-progress uploads of a bucket, sorted by key then upload id. */
  async list(bucket: string): Promise<UploadInfo[]> {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch(() => []);
    const uploads: UploadInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      try {
        const meta = await this.getMeta(entry.name);
        if (meta.bucket === bucket) {
          uploads.push({
            uploadId: entry.name,
            bucket: meta.bucket,
            key: meta.key,
            createdAt: new Date(meta.createdAt),
          });
        }
      } catch {
        // A concurrently aborted upload may disappear while listing.
      }
    }
    return uploads.sort((a, b) =>
      a.key === b.key ? a.uploadId.localeCompare(b.uploadId) : a.key.localeCompare(b.key),
    );
  }

  async listParts(uploadId: string): Promise<PartInfo[]> {
    await this.getMeta(uploadId);
    const parts = await this.readParts(uploadId);
    return Object.entries(parts)
      .map(([partNumber, part]) => ({
        partNumber: Number(partNumber),
        etag: part.etag,
        size: part.size,
        lastModified: new Date(part.lastModified),
      }))
      .sort((a, b) => a.partNumber - b.partNumber);
  }

  async abort(uploadId: string): Promise<void> {
    await this.withLock(uploadId, () => rm(this.uploadDirectory(uploadId), { recursive: true, force: true }));
  }

  async complete(uploadId: string, requested: { partNumber: number; etag?: string }[]): Promise<CompletedMultipart> {
    const meta = await this.getMeta(uploadId);
    const parts = await this.readParts(uploadId);
    if (requested.length === 0) {
      throw S3Error.invalidArgument('CompleteMultipartUpload requires at least one part');
    }

    const sorted = [...requested].sort((a, b) => a.partNumber - b.partNumber);
    let previous = 0;
    for (const part of sorted) {
      const stored = parts[part.partNumber];
      if (part.partNumber <= previous) {
        throw S3Error.invalidArgument('Part numbers must be unique and ascending');
      }
      previous = part.partNumber;
      if (!stored) {
        throw S3Error.invalidArgument(`Part ${part.partNumber} was never uploaded`);
      }
      if (part.etag && part.etag.replaceAll('"', '') !== stored.etag) {
        throw S3Error.invalidArgument(`ETag for part ${part.partNumber} does not match`);
      }
    }

    const outputPath = path.join(this.uploadDirectory(uploadId), 'complete.body');
    const writer = Bun.file(outputPath).writer();
    const sha1 = createHash('sha1');
    const partDigests: Buffer[] = [];
    let size = 0;

    try {
      for (const part of sorted) {
        const stored = parts[part.partNumber];
        if (!stored) {
          throw S3Error.invalidArgument(`Part ${part.partNumber} was never uploaded`);
        }
        partDigests.push(Buffer.from(stored.etag, 'hex'));

        const reader = Bun.file(this.partPath(uploadId, part.partNumber)).stream().getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          writer.write(value);
          sha1.update(value);
          size += value.byteLength;
        }
      }
      await writer.end();
    } catch (error) {
      try {
        await writer.end();
      } catch {
        // preserve the original error
      }
      throw error;
    }

    const etag = `${createHash('md5').update(Buffer.concat(partDigests)).digest('hex')}-${sorted.length}`;
    return {
      path: outputPath,
      size,
      etag,
      sha1: sha1.digest('hex'),
      bucket: meta.bucket,
      key: meta.key,
      metadata: meta.metadata,
    };
  }

  private uploadDirectory(uploadId: string): string {
    return path.join(this.directory, uploadId);
  }

  private metaPath(uploadId: string): string {
    return path.join(this.uploadDirectory(uploadId), 'meta.json');
  }

  private partsPath(uploadId: string): string {
    return path.join(this.uploadDirectory(uploadId), 'parts.json');
  }

  private partPath(uploadId: string, partNumber: number): string {
    return path.join(this.uploadDirectory(uploadId), `${partNumber}.part`);
  }

  private async readParts(uploadId: string): Promise<Record<number, StoredPart>> {
    try {
      return JSON.parse(await readFile(this.partsPath(uploadId), 'utf8')) as Record<number, StoredPart>;
    } catch {
      throw noSuchUpload();
    }
  }

  private async writeParts(uploadId: string, parts: Record<number, StoredPart>): Promise<void> {
    const target = this.partsPath(uploadId);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(parts));
    await rename(temporary, target);
  }

  /**
   * Serializes mutations of one upload. A single replica owns the PVC, so an
   * in-process chain is enough to keep concurrent UploadPart requests from
   * losing each other's metadata updates.
   */
  private withLock<T>(uploadId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(uploadId) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(uploadId, tail);
    void tail.then(() => {
      if (this.locks.get(uploadId) === tail) {
        this.locks.delete(uploadId);
      }
    });
    return next;
  }
}

function noSuchUpload(): S3Error {
  return new S3Error('NoSuchUpload', 404, 'The specified multipart upload does not exist.');
}
