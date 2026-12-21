import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

type ClientUidFile = { clientUid: string };

const CLIENT_UID_PREFIX = 's3drive';
const CLIENT_UID_FILE = 'clientUid.json';

/**
 * Returns a stable client UID for this deployment, persisted in the cache dir.
 */
export async function getOrCreateClientUid(cacheDir: string): Promise<string> {
  const filePath = path.join(cacheDir, CLIENT_UID_FILE);
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Partial<ClientUidFile>;
    if (typeof parsed.clientUid === 'string' && parsed.clientUid.startsWith(`${CLIENT_UID_PREFIX}-`)) {
      return parsed.clientUid;
    }
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }

  const clientUid = `${CLIENT_UID_PREFIX}-${crypto.randomUUID()}`;
  await mkdir(cacheDir, { recursive: true });
  await writeFile(filePath, `${JSON.stringify({ clientUid }, null, 2)}\n`);
  return clientUid;
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
