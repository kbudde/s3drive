import { createHash } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { createAwsChunkedDecoder } from './aws-chunked';

export type StagedBody = {
  path: string;
  size: number;
  sha256: string;
  md5: string;
  sha1: string;
  /** aws-chunked trailing headers, e.g. checksums sent by newer SDKs. */
  trailers?: Record<string, string>;
};

/**
 * Streams a request body to a file while hashing it.
 *
 * Staging makes the upload retryable, gives us the exact size and hashes before
 * talking to Proton Drive, and decodes aws-chunked framing when needed.
 */
export async function stageBody(
  body: ReadableStream<Uint8Array> | null,
  directory: string,
  options: { awsChunked?: boolean } = {},
): Promise<StagedBody> {
  const trailers: Record<string, string> = {};
  const source =
    options.awsChunked && body
      ? body.pipeThrough(
          createAwsChunkedDecoder({
            onTrailer: (name, value) => {
              trailers[name] = value;
            },
          }),
        )
      : body;

  const staged = await stageStream(source, directory);
  return Object.keys(trailers).length > 0 ? { ...staged, trailers } : staged;
}

/** Stages an arbitrary byte stream, e.g. a copied source object. */
export async function stageStream(
  body: ReadableStream<Uint8Array> | null | undefined,
  directory: string,
): Promise<StagedBody> {
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `${crypto.randomUUID()}.body`);
  const writer = Bun.file(filePath).writer();

  const sha256 = createHash('sha256');
  const md5 = createHash('md5');
  const sha1 = createHash('sha1');
  let size = 0;

  const reader = body?.getReader();

  try {
    if (reader) {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        if (value.byteLength === 0) {
          continue;
        }
        writer.write(value);
        sha256.update(value);
        md5.update(value);
        sha1.update(value);
        size += value.byteLength;
      }
    }
    await writer.end();
  } catch (error) {
    await reader?.cancel().catch(() => undefined);
    try {
      await writer.end();
    } catch {
      // preserve the original error
    }
    await rm(filePath, { force: true });
    throw error;
  }

  return {
    path: filePath,
    size,
    sha256: sha256.digest('hex'),
    md5: md5.digest('hex'),
    sha1: sha1.digest('hex'),
  };
}

export function fileStream(filePath: string): ReadableStream<Uint8Array> {
  return Bun.file(filePath).stream() as ReadableStream<Uint8Array>;
}

export async function removeStagedBody(staged: StagedBody): Promise<void> {
  await rm(staged.path, { force: true });
}
