const CRLF = new Uint8Array([0x0d, 0x0a]);
const textDecoder = new TextDecoder();

export type AwsChunkedOptions = {
  /** Receives trailing headers such as `x-amz-checksum-crc32` after the body. */
  onTrailer?: (name: string, value: string) => void;
};

/**
 * Decodes an `aws-chunked` request body (chunk-size;chunk-signature=... framing)
 * into the raw payload.
 *
 * Chunk signatures are not verified here: the outer SigV4 signature already
 * authenticates the request, and the payload hash is checked against the staged
 * body when the client provides a real hash.
 */
export function createAwsChunkedDecoder(options: AwsChunkedOptions = {}): TransformStream<Uint8Array, Uint8Array> {
  let buffer: Uint8Array = new Uint8Array(0);
  let state: 'header' | 'data' | 'trailer' | 'done' = 'header';
  let remaining = 0;

  function process(controller: TransformStreamDefaultController<Uint8Array>): void {
    for (;;) {
      if (state === 'done') {
        buffer = new Uint8Array(0);
        return;
      }

      if (state === 'trailer') {
        const lineEnd = indexOfCrlf(buffer);
        if (lineEnd === -1) {
          return;
        }
        const line = textDecoder.decode(buffer.subarray(0, lineEnd));
        buffer = buffer.subarray(lineEnd + 2);
        if (line === '') {
          state = 'done';
          return;
        }
        const colon = line.indexOf(':');
        if (colon > 0) {
          options.onTrailer?.(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
        }
        continue;
      }

      if (state === 'header') {
        const lineEnd = indexOfCrlf(buffer);
        if (lineEnd === -1) {
          return;
        }
        const line = new TextDecoder().decode(buffer.subarray(0, lineEnd));
        buffer = buffer.subarray(lineEnd + 2);
        const sizeText = line.split(';', 1)[0]?.trim() ?? '';
        const size = Number.parseInt(sizeText, 16);
        if (!Number.isFinite(size) || size < 0) {
          throw new Error(`Invalid aws-chunked chunk size: ${sizeText}`);
        }
        if (size === 0) {
          state = 'trailer';
        } else {
          remaining = size;
          state = 'data';
        }
        continue;
      }

      if (buffer.length === 0) {
        return;
      }
      const take = Math.min(remaining, buffer.length);
      // Copy into a fresh ArrayBuffer-backed view to match the DOM stream types.
      const output = new Uint8Array(take);
      output.set(buffer.subarray(0, take));
      controller.enqueue(output);
      buffer = buffer.subarray(take);
      remaining -= take;

      if (remaining === 0) {
        if (buffer.length < 2) {
          return;
        }
        buffer = buffer.subarray(2);
        state = 'header';
      } else {
        return;
      }
    }
  }

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer = concat(buffer, chunk);
      process(controller);
    },
    flush(controller) {
      if (state === 'data' && remaining > 0) {
        throw new Error('Truncated aws-chunked body');
      }
      process(controller);
    },
  });
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) {
    return right;
  }
  const result = new Uint8Array(left.length + right.length);
  result.set(left);
  result.set(right, left.length);
  return result;
}

function indexOfCrlf(buffer: Uint8Array): number {
  for (let index = 0; index + 1 < buffer.length; index += 1) {
    if (buffer[index] === CRLF[0] && buffer[index + 1] === CRLF[1]) {
      return index;
    }
  }
  return -1;
}
