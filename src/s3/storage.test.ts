import { beforeEach, describe, expect, test } from 'bun:test';

import { FakeDriveBackend } from '../dev/fake-backend';
import { S3Storage } from './storage';

let backend: FakeDriveBackend;
let storage: S3Storage;

beforeEach(async () => {
  backend = new FakeDriveBackend();
  storage = new S3Storage(backend);
  await storage.init();
});

function source(text: string) {
  const bytes = new TextEncoder().encode(text);
  return { stream: new Blob([bytes]).stream(), size: bytes.byteLength };
}

describe('S3Storage buckets', () => {
  test('creates, lists and deletes buckets', async () => {
    await storage.createBucket('alpha');
    await storage.createBucket('beta');

    const buckets = await storage.listBuckets();
    expect(buckets.map((bucket) => bucket.name)).toEqual(['alpha', 'beta']);

    await storage.deleteBucket('beta');
    expect((await storage.listBuckets()).map((bucket) => bucket.name)).toEqual(['alpha']);
  });

  test('rejects duplicate buckets', async () => {
    await storage.createBucket('alpha');
    await expect(storage.createBucket('alpha')).rejects.toThrow('already own it');
  });

  test('refuses to delete a non-empty bucket', async () => {
    const bucket = await storage.createBucket('alpha');
    await storage.putObject('alpha', 'file.txt', source('data'), {});
    expect(bucket.type).toBe('folder');
    await expect(storage.deleteBucket('alpha')).rejects.toThrow('not empty');
  });

  test('requires buckets to exist', async () => {
    await expect(storage.headBucket('missing')).rejects.toThrow('does not exist');
  });
});

describe('S3Storage objects', () => {
  test('creates nested folders for object keys and finds them again', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'a/b/c.txt', source('hello'), { contentType: 'text/plain' });

    const entry = await storage.findObject('alpha', 'a/b/c.txt');
    expect(entry?.name).toBe('c.txt');
    expect(entry?.size).toBe(5);
    expect(entry?.metadata.contentType).toBe('text/plain');

    expect(await storage.findObject('alpha', 'a/b/missing.txt')).toBeUndefined();
  });

  test('overwrites by uploading a new revision on the same node', async () => {
    await storage.createBucket('alpha');
    const first = await storage.putObject('alpha', 'file.txt', source('one'), {});
    const second = await storage.putObject('alpha', 'file.txt', source('two'), {});

    expect(second.uid).toBe(first.uid);
    expect(second.size).toBe(3);
  });

  test('rejects a key that collides with a folder', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'dir/file.txt', source('x'), {});
    await expect(storage.putObject('alpha', 'dir', source('y'), {})).rejects.toThrow('folder already exists');
  });

  test('lists with prefix, delimiter and pagination', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'a.txt', source('a'), {});
    await storage.putObject('alpha', 'dir/b.txt', source('b'), {});
    await storage.putObject('alpha', 'dir/c.txt', source('c'), {});
    await storage.putObject('alpha', 'dir2/d.txt', source('d'), {});

    const top = await storage.listObjects('alpha', { delimiter: '/' });
    expect(top.objects.map((item) => item.key)).toEqual(['a.txt']);
    expect(top.commonPrefixes).toEqual(['dir/', 'dir2/']);

    const inside = await storage.listObjects('alpha', { prefix: 'dir/', delimiter: '/' });
    expect(inside.objects.map((item) => item.key)).toEqual(['dir/b.txt', 'dir/c.txt']);
    expect(inside.commonPrefixes).toEqual([]);

    const firstPage = await storage.listObjects('alpha', { maxKeys: 2 });
    expect(firstPage.isTruncated).toBe(true);
    expect(firstPage.nextToken).toBeDefined();

    const secondPage = await storage.listObjects('alpha', { maxKeys: 2, continuationToken: firstPage.nextToken });
    expect(secondPage.objects.length).toBeGreaterThan(0);
    expect(secondPage.objects[0]?.key).toBe('dir/b.txt');
  });

  test('copies objects and deletes them', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'source.txt', source('copy me'), { etag: 'abc' });
    const copy = await storage.copyObject('alpha', 'source.txt', 'alpha', 'nested/copy.txt');

    expect(copy.name).toBe('copy.txt');
    expect(copy.metadata.etag).toBe('abc');

    await storage.removeObject('alpha', 'nested/copy.txt');
    expect(await storage.findObject('alpha', 'nested/copy.txt')).toBeUndefined();
  });
});
