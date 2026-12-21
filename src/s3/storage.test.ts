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

  test('serializes concurrent uploads of the same key', async () => {
    await storage.createBucket('alpha');
    const [first, second] = await Promise.all([
      storage.putObject('alpha', 'same.txt', source('one'), {}),
      storage.putObject('alpha', 'same.txt', source('two'), {}),
    ]);

    expect(second.uid).toBe(first.uid);
    expect((await storage.findObject('alpha', 'same.txt'))?.size).toBe(3);
  });

  test('creates a shared folder once for concurrent uploads', async () => {
    await storage.createBucket('alpha');
    const uploaded = await Promise.all([
      storage.putObject('alpha', 'shared/a.txt', source('a'), {}),
      storage.putObject('alpha', 'shared/b.txt', source('b'), {}),
    ]);

    expect(uploaded.map((entry) => entry.name).sort()).toEqual(['a.txt', 'b.txt']);
    expect(await storage.findObject('alpha', 'shared/a.txt')).toBeDefined();
    expect(await storage.findObject('alpha', 'shared/b.txt')).toBeDefined();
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

  test('lists a prefix without visiting unrelated folders', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'wanted/a.txt', source('a'), {});
    await storage.putObject('alpha', 'wanted/sub/b.txt', source('b'), {});
    for (let i = 0; i < 5; i += 1) {
      await storage.putObject('alpha', `unrelated/${i}/file.txt`, source('x'), {});
    }

    const bucket = await storage.headBucket('alpha');
    const wanted = await backend.getChild(bucket.uid, 'wanted');
    const sub = await backend.getChild(wanted?.uid ?? '', 'sub');
    backend.listChildrenCalls.length = 0;

    const result = await storage.listObjects('alpha', { prefix: 'wanted/' });
    expect(result.objects.map((item) => item.key)).toEqual(['wanted/a.txt', 'wanted/sub/', 'wanted/sub/b.txt']);
    for (const uid of backend.listChildrenCalls) {
      expect(['root', bucket.uid, wanted?.uid, sub?.uid]).toContain(uid);
    }
  });

  test('delimiter listings only read one folder level', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'wanted/a.txt', source('a'), {});
    await storage.putObject('alpha', 'wanted/sub/b.txt', source('b'), {});

    const bucket = await storage.headBucket('alpha');
    const wanted = await backend.getChild(bucket.uid, 'wanted');
    const sub = await backend.getChild(wanted?.uid ?? '', 'sub');
    backend.listChildrenCalls.length = 0;

    const result = await storage.listObjects('alpha', { prefix: 'wanted/', delimiter: '/' });
    expect(result.objects.map((item) => item.key)).toEqual(['wanted/a.txt']);
    expect(result.commonPrefixes).toEqual(['wanted/sub/']);
    expect(backend.listChildrenCalls).not.toContain(sub?.uid);
  });

  test('handles partial prefixes with a delimiter', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'dir/sub/x.txt', source('x'), {});
    await storage.putObject('alpha', 'dir/summary.txt', source('s'), {});

    const result = await storage.listObjects('alpha', { prefix: 'dir/su', delimiter: '/' });
    expect(result.commonPrefixes).toEqual(['dir/sub/']);
    expect(result.objects.map((item) => item.key)).toEqual(['dir/summary.txt']);
  });

  test('pages through delimiter listings without repeating a common prefix', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'dir/a.txt', source('a'), {});
    await storage.putObject('alpha', 'top.txt', source('t'), {});

    const first = await storage.listObjects('alpha', { delimiter: '/', maxKeys: 1 });
    expect(first.commonPrefixes).toEqual(['dir/']);
    expect(first.isTruncated).toBe(true);

    const second = await storage.listObjects('alpha', {
      delimiter: '/',
      maxKeys: 1,
      continuationToken: first.nextToken,
    });
    expect(second.commonPrefixes).toEqual([]);
    expect(second.objects.map((item) => item.key)).toEqual(['top.txt']);
  });

  test('pages through a full listing without duplicates or gaps', async () => {
    await storage.createBucket('alpha');
    const keys = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'];
    for (const key of keys) {
      await storage.putObject('alpha', key, source(key), {});
    }

    const collected: string[] = [];
    let token: string | undefined;
    do {
      const page = await storage.listObjects('alpha', {
        maxKeys: 2,
        ...(token ? { continuationToken: token } : {}),
      });
      collected.push(...page.objects.map((item) => item.key));
      token = page.nextToken;
    } while (token);

    expect(collected).toEqual(keys);
  });

  test('supports non-slash delimiters', async () => {
    await storage.createBucket('alpha');
    for (const key of ['a-1.txt', 'a-2.txt', 'b.txt']) {
      await storage.putObject('alpha', key, source('x'), {});
    }

    const result = await storage.listObjects('alpha', { delimiter: '-' });
    expect(result.commonPrefixes).toEqual(['a-']);
    expect(result.objects.map((item) => item.key)).toEqual(['b.txt']);
  });

  test('returns nothing for a prefix below a missing folder', async () => {
    await storage.createBucket('alpha');
    await storage.putObject('alpha', 'existing/file.txt', source('x'), {});

    const result = await storage.listObjects('alpha', { prefix: 'missing/deep/' });
    expect(result.objects).toEqual([]);
    expect(result.commonPrefixes).toEqual([]);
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
