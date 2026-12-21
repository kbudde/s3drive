export type RangeRequest = {
  start: number;
  end?: number;
};

/**
 * Parses a single-range `Range` header. Multi-range and malformed headers are
 * ignored, which is what S3 does: the full object is returned.
 */
export function parseRange(header: string | null, size: number): RangeRequest | undefined {
  if (!header) {
    return undefined;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    return undefined;
  }

  const [, rawStart = '', rawEnd = ''] = match;
  if (rawStart === '' && rawEnd === '') {
    return undefined;
  }

  if (rawStart === '') {
    const suffixLength = Number(rawEnd);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return undefined;
    }
    return { start: Math.max(0, size - suffixLength) };
  }

  const start = Number(rawStart);
  const end = rawEnd === '' ? undefined : Number(rawEnd);
  if (!Number.isFinite(start) || start >= size || (end !== undefined && end < start)) {
    return { start: size, end: size - 1 };
  }

  return {
    start,
    ...(end !== undefined ? { end: Math.min(end, size - 1) } : {}),
  };
}

export function isSatisfiable(range: RangeRequest, size: number): boolean {
  return size > 0 && range.start < size;
}

export function contentRange(range: RangeRequest, size: number): string {
  const end = range.end ?? size - 1;
  return `bytes ${range.start}-${end}/${size}`;
}
