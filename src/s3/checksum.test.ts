import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { computeChecksum, requestedChecksums } from './checksum';
import { stageBody } from './staging';

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

describe('checksums', () => {
  test('computes crc32 and crc32c', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 's3drive-checksum-'));
    try {
      const staged = await stageBody(streamOf(new TextEncoder().encode('123456789')), directory);
      // Check values for "123456789": CRC32 0xcbf43926, CRC32C 0xe3069283.
      expect(await computeChecksum('crc32', staged)).toBe(Buffer.from('cbf43926', 'hex').toString('base64'));
      expect(await computeChecksum('crc32c', staged)).toBe(Buffer.from('e3069283', 'hex').toString('base64'));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('reads checksums from headers and trailers', () => {
    const headers = new Headers({ 'x-amz-checksum-crc32': 'header-value' });
    expect(requestedChecksums(headers, { 'x-amz-checksum-sha1': 'trailer-value' })).toEqual([
      { algorithm: 'crc32', value: 'header-value' },
      { algorithm: 'sha1', value: 'trailer-value' },
    ]);
  });
});
