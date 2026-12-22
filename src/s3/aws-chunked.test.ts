import { describe, expect, test } from 'bun:test';

import { type AwsChunkedOptions, createAwsChunkedDecoder } from './aws-chunked';

const decoder = new TextDecoder();

async function decode(input: Uint8Array, chunkSizes: number[] = [], options: AwsChunkedOptions = {}): Promise<string> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (chunkSizes.length === 0) {
        controller.enqueue(input);
      } else {
        let offset = 0;
        for (const size of chunkSizes) {
          controller.enqueue(input.subarray(offset, offset + size));
          offset += size;
        }
      }
      controller.close();
    },
  });

  const reader = stream.pipeThrough(createAwsChunkedDecoder(options)).getReader();
  const output: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    output.push(value);
  }
  return decoder.decode(concat(output));
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function encode(body: string): Uint8Array {
  return new TextEncoder().encode(body);
}

describe('createAwsChunkedDecoder', () => {
  test('decodes signed chunks', async () => {
    const input = encode('5;chunk-signature=abc\r\nhello\r\n0;chunk-signature=def\r\n\r\n');
    expect(await decode(input)).toBe('hello');
  });

  test('decodes unsigned chunks with trailers', async () => {
    const input = encode('6\r\nhello \r\n6\r\nworld!\r\n0\r\nx-amz-checksum-crc32:AAAAAA==\r\n\r\n');
    expect(await decode(input)).toBe('hello world!');
  });

  test('reports trailers to the caller', async () => {
    const trailers: Record<string, string> = {};
    const input = encode('5\r\nhello\r\n0\r\nx-amz-checksum-crc32:AAAAAA==\r\nx-amz-checksum-sha256:BBBB\r\n\r\n');
    expect(
      await decode(input, [], {
        onTrailer: (name, value) => {
          trailers[name] = value;
        },
      }),
    ).toBe('hello');
    expect(trailers).toEqual({ 'x-amz-checksum-crc32': 'AAAAAA==', 'x-amz-checksum-sha256': 'BBBB' });
  });

  test('handles arbitrary network chunking', async () => {
    const input = encode('5;chunk-signature=abc\r\nhello\r\n0;chunk-signature=def\r\n\r\n');
    expect(await decode(input, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toBe('hello');
  });

  test('rejects a truncated body', async () => {
    const input = encode('5;chunk-signature=abc\r\nhel');
    await expect(decode(input)).rejects.toThrow('Truncated aws-chunked body');
  });
});
