import { describe, expect, test } from 'bun:test';

import { contentRange, isSatisfiable, parseRange } from './range';

describe('parseRange', () => {
  test('returns undefined without a header', () => {
    expect(parseRange(null, 100)).toBeUndefined();
  });

  test('parses an explicit range', () => {
    expect(parseRange('bytes=2-5', 100)).toEqual({ start: 2, end: 5 });
  });

  test('parses an open-ended range', () => {
    expect(parseRange('bytes=95-', 100)).toEqual({ start: 95 });
  });

  test('parses a suffix range', () => {
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90 });
    expect(parseRange('bytes=-1000', 100)).toEqual({ start: 0 });
  });

  test('clamps the end to the object size', () => {
    expect(parseRange('bytes=10-1000', 100)).toEqual({ start: 10, end: 99 });
  });

  test('ignores malformed and multi ranges', () => {
    expect(parseRange('bytes=0-1,3-4', 100)).toBeUndefined();
    expect(parseRange('items=0-1', 100)).toBeUndefined();
    expect(parseRange('bytes=-', 100)).toBeUndefined();
  });

  test('marks out-of-bounds ranges as unsatisfiable', () => {
    const range = parseRange('bytes=200-300', 100);
    expect(range).toEqual({ start: 100, end: 99 });
    expect(range && isSatisfiable(range, 100)).toBe(false);
  });
});

describe('contentRange', () => {
  test('formats the response header', () => {
    expect(contentRange({ start: 2, end: 5 }, 100)).toBe('bytes 2-5/100');
    expect(contentRange({ start: 90 }, 100)).toBe('bytes 90-99/100');
  });
});
