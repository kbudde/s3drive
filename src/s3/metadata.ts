import type { DriveEntry, S3Metadata } from '../drive/backend';

const META_PREFIX = 'x-amz-meta-';

export function metadataFromHeaders(headers: Headers): S3Metadata {
  const userMetadata: Record<string, string> = {};
  for (const [name, value] of headers) {
    if (name.startsWith(META_PREFIX)) {
      userMetadata[name.slice(META_PREFIX.length)] = value;
    }
  }

  const contentType = headers.get('content-type');
  const contentEncoding = headers.get('content-encoding');
  const contentDisposition = headers.get('content-disposition');
  const contentLanguage = headers.get('content-language');
  const cacheControl = headers.get('cache-control');
  const expires = headers.get('expires');

  return {
    ...(contentType ? { contentType } : {}),
    ...(contentEncoding ? { contentEncoding } : {}),
    ...(contentDisposition ? { contentDisposition } : {}),
    ...(contentLanguage ? { contentLanguage } : {}),
    ...(cacheControl ? { cacheControl } : {}),
    ...(expires ? { expires } : {}),
    ...(Object.keys(userMetadata).length > 0 ? { userMetadata } : {}),
  };
}

export function etagOf(entry: DriveEntry): string {
  return entry.metadata.etag ?? entry.uid;
}

export function applyObjectHeaders(
  headers: Headers,
  entry: DriveEntry,
  options: { checksumMode?: boolean } = {},
): void {
  headers.set('Content-Type', entry.metadata.contentType ?? entry.mediaType ?? 'application/octet-stream');
  headers.set('Content-Length', String(entry.size));
  headers.set('Last-Modified', entry.modificationTime.toUTCString());
  headers.set('ETag', `"${etagOf(entry)}"`);
  headers.set('Accept-Ranges', 'bytes');

  if (options.checksumMode) {
    for (const [algorithm, value] of Object.entries(entry.metadata.checksums ?? {})) {
      if (value) {
        headers.set(`x-amz-checksum-${algorithm}`, value);
      }
    }
  }

  const optionalHeaders: [string, string | undefined][] = [
    ['Content-Encoding', entry.metadata.contentEncoding],
    ['Content-Disposition', entry.metadata.contentDisposition],
    ['Content-Language', entry.metadata.contentLanguage],
    ['Cache-Control', entry.metadata.cacheControl],
    ['Expires', entry.metadata.expires],
  ];
  for (const [name, value] of optionalHeaders) {
    if (value) {
      headers.set(name, value);
    }
  }

  for (const [name, value] of Object.entries(entry.metadata.userMetadata ?? {})) {
    headers.set(`x-amz-meta-${name}`, value);
  }
}
