import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ConsoleLogger } from '../logger';
import { FileSessionCredentials } from './session';

let directory: string;
let sessionPath: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 's3drive-session-'));
  sessionPath = path.join(directory, 'auth-session.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createCredentials() {
  return new FileSessionCredentials(sessionPath, new ConsoleLogger('error'));
}

describe('FileSessionCredentials', () => {
  test('starts empty when no session file exists', async () => {
    const credentials = createCredentials();
    await credentials.load();

    expect(credentials.isLoggedIn()).toBe(false);
    expect(credentials.uid).toBeUndefined();
    expect(credentials.getUserKeyPassword()).toBeUndefined();
  });

  test('persists session info and user key password atomically', async () => {
    const credentials = createCredentials();
    await credentials.setUserKeyPassword('key-password');
    await credentials.setSessionInfo({ uid: 'uid-1', accessToken: 'access-1', refreshToken: 'refresh-1' });

    const file = await readFile(sessionPath, 'utf8');
    const stored = JSON.parse(file);
    expect(stored.userKeyPassword).toBe('key-password');
    expect(stored.session).toEqual({ uid: 'uid-1', accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(typeof stored.cachePassword).toBe('string');

    const mode = (await stat(sessionPath)).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  test('loads a persisted session and keeps refreshed tokens on disk', async () => {
    const first = createCredentials();
    await first.setUserKeyPassword('key-password');
    await first.setSessionInfo({ uid: 'uid-1', accessToken: 'access-1', refreshToken: 'refresh-1' });

    const second = createCredentials();
    await second.load();
    expect(second.isLoggedIn()).toBe(true);
    expect(second.uid).toBe('uid-1');

    await second.setSessionInfo({ uid: 'uid-1', accessToken: 'access-2', refreshToken: 'refresh-2' });

    const stored = JSON.parse(await readFile(sessionPath, 'utf8'));
    expect(stored.session).toEqual({ uid: 'uid-1', accessToken: 'access-2', refreshToken: 'refresh-2' });
  });

  test('notifies listeners when the session changes', async () => {
    const credentials = createCredentials();
    let calls = 0;
    credentials.on('sessionInfoChanged', () => {
      calls += 1;
    });

    await credentials.setUserKeyPassword('key-password');
    await credentials.setSessionInfo({ uid: 'uid-1', accessToken: 'access-1' });

    expect(calls).toBe(2);
  });

  test('ignores an invalid session file', async () => {
    await writeFile(sessionPath, JSON.stringify({ session: { uid: 1 } }));
    const credentials = createCredentials();
    await credentials.load();

    expect(credentials.isLoggedIn()).toBe(false);
  });

  test('sign out clears the file', async () => {
    const credentials = createCredentials();
    await credentials.setUserKeyPassword('key-password');
    await credentials.setSessionInfo({ uid: 'uid-1', accessToken: 'access-1' });

    await credentials.signOut();

    expect(credentials.isLoggedIn()).toBe(false);
    expect(await Bun.file(sessionPath).exists()).toBe(false);
  });
});
