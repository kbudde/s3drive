import { Database } from 'bun:sqlite';

import type { EntityResult, ProtonDriveCache } from '@protontech/drive-sdk';

const SQLITE_BUSY_TIMEOUT_MS = 5000;

type EntityRow = { value: string };
type KeyRow = { key: string };

/**
 * SQLite-backed ProtonDriveCache. The SDK owns the serialization of values;
 * this class only stores key/value pairs plus the tag index used for lookups.
 */
export class SQLiteCache implements ProtonDriveCache<string> {
  private readonly db: Database;

  constructor(cacheFile: string) {
    this.db = new Database(cacheFile, { create: true });
    this.db.run('PRAGMA journal_mode = WAL');
    this.db.run('PRAGMA synchronous = NORMAL');
    this.db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    this.db.run('CREATE TABLE IF NOT EXISTS entities (key TEXT PRIMARY KEY, value TEXT)');
    this.db.run('CREATE TABLE IF NOT EXISTS entities_labels (label TEXT, key TEXT, UNIQUE (label, key))');
  }

  close(): void {
    this.db.close();
  }

  async clear(): Promise<void> {
    this.db.run('DELETE FROM entities');
    this.db.run('DELETE FROM entities_labels');
  }

  async setEntity(key: string, data: string, tags?: string[]): Promise<void> {
    this.db.query('INSERT OR REPLACE INTO entities (key, value) VALUES ($key, $data)').run({ $key: key, $data: data });
    this.db.query('DELETE FROM entities_labels WHERE key = $key').run({ $key: key });
    const insertTag = this.db.query('INSERT OR REPLACE INTO entities_labels (label, key) VALUES ($tag, $key)');
    for (const tag of tags ?? []) {
      insertTag.run({ $tag: tag, $key: key });
    }
  }

  async getEntity(key: string): Promise<string> {
    const row = this.db.query('SELECT value FROM entities WHERE key = $key').get({ $key: key }) as EntityRow | null;
    if (!row) {
      throw new Error(`Entity ${key} not found`);
    }
    return row.value;
  }

  async *iterateEntities(keys: string[]): AsyncGenerator<EntityResult<string>> {
    for (const key of keys) {
      try {
        yield { key, ok: true, value: await this.getEntity(key) };
      } catch (error) {
        yield { key, ok: false, error: `${error}` };
      }
    }
  }

  async *iterateEntitiesByTag(tag: string): AsyncGenerator<EntityResult<string>> {
    const rows = this.db.query('SELECT key FROM entities_labels WHERE label = $tag').all({ $tag: tag }) as KeyRow[];
    yield* this.iterateEntities(rows.map((row) => row.key));
  }

  async removeEntities(keys: string[]): Promise<void> {
    const removeEntity = this.db.query('DELETE FROM entities WHERE key = $key');
    const removeTags = this.db.query('DELETE FROM entities_labels WHERE key = $key');
    for (const key of keys) {
      removeEntity.run({ $key: key });
      removeTags.run({ $key: key });
    }
  }
}
