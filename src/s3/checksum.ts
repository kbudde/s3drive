import type { S3Checksums } from '../drive/backend';
import type { StagedBody } from './staging';

export type ChecksumAlgorithm = 'crc32' | 'crc32c' | 'sha1' | 'sha256';

export type RequestedChecksum = {
  algorithm: ChecksumAlgorithm;
  value: string;
};

const ALGORITHMS: ChecksumAlgorithm[] = ['crc32', 'crc32c', 'sha1', 'sha256'];

/**
 * Checksums the client sent, either as request headers or as aws-chunked
 * trailers (`x-amz-checksum-*`).
 */
export function requestedChecksums(headers: Headers, trailers: Record<string, string> = {}): RequestedChecksum[] {
  const checksums: RequestedChecksum[] = [];
  for (const algorithm of ALGORITHMS) {
    const name = `x-amz-checksum-${algorithm}`;
    const value = headers.get(name) ?? trailers[name];
    if (value) {
      checksums.push({ algorithm, value });
    }
  }
  return checksums;
}

/** The `Content-MD5` header, base64 encoded, if the client sent one. */
export function contentMd5(headers: Headers): string | undefined {
  return headers.get('content-md5') ?? undefined;
}

export function md5Base64(hexMd5: string): string {
  return hexToBase64(hexMd5);
}

/** Computes one checksum of a staged body, base64 encoded like S3 expects. */
export async function computeChecksum(algorithm: ChecksumAlgorithm, staged: StagedBody): Promise<string> {
  switch (algorithm) {
    case 'sha1':
      return hexToBase64(staged.sha1);
    case 'sha256':
      return hexToBase64(staged.sha256);
    case 'crc32':
      return crcFile(staged.path, CRC32_TABLE);
    case 'crc32c':
      return crcFile(staged.path, CRC32C_TABLE);
  }
}

/** Checksums worth persisting so `x-amz-checksum-mode: ENABLED` can return them. */
export async function checksumsToStore(staged: StagedBody, requested: RequestedChecksum[]): Promise<S3Checksums> {
  const checksums: S3Checksums = {
    sha1: hexToBase64(staged.sha1),
    sha256: hexToBase64(staged.sha256),
  };
  for (const { algorithm } of requested) {
    if (algorithm === 'crc32' || algorithm === 'crc32c') {
      checksums[algorithm] = await computeChecksum(algorithm, staged);
    }
  }
  return checksums;
}

async function crcFile(filePath: string, table: Uint32Array): Promise<string> {
  let crc = 0xffffffff;
  for await (const chunk of Bun.file(filePath).stream()) {
    for (const byte of chunk) {
      crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
  }
  const digest = Buffer.alloc(4);
  digest.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return digest.toString('base64');
}

function hexToBase64(hex: string): string {
  return Buffer.from(hex, 'hex').toString('base64');
}

function crcTable(polynomial: number): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? (polynomial ^ (value >>> 1)) >>> 0 : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}

const CRC32_TABLE = crcTable(0xedb88320);
const CRC32C_TABLE = crcTable(0x82f63b78);
