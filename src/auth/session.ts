import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Logger, SessionCredentials, SessionInfo } from '../vendor/proton-account';

/**
 * On-disk session snapshot. The shape matches the official Drive CLI's
 * auth-session.json so a CLI session can be imported.
 */
export type StoredSession = {
  cachePassword?: string;
  userKeyPassword: string;
  session: SessionInfo;
  telemetryEnabled?: boolean;
};

/**
 * Session credentials persisted as a JSON file.
 *
 * Proton rotates the refresh token on every refresh. The file is therefore the
 * single source of truth and every update is written atomically before the new
 * token is used again.
 */
export class FileSessionCredentials implements SessionCredentials {
  private cachePassword?: string;
  private userKeyPassword?: string;
  private sessionInfo?: SessionInfo;
  private telemetryEnabled?: boolean;

  private readonly listeners = new Set<() => void>();
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly logger: Logger,
  ) {}

  get uid(): string | undefined {
    return this.sessionInfo?.uid;
  }

  get accessToken(): string | undefined {
    return this.sessionInfo?.accessToken;
  }

  get refreshToken(): string | undefined {
    return this.sessionInfo?.refreshToken;
  }

  on(_event: 'sessionInfoChanged', callback: () => void): void {
    this.listeners.add(callback);
  }

  isLoggedIn(): boolean {
    return Boolean(this.userKeyPassword && this.sessionInfo);
  }

  isTelemetryEnabled(): boolean {
    return this.telemetryEnabled ?? false;
  }

  getUserKeyPassword(): string | undefined {
    return this.userKeyPassword;
  }

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isNotFound(error)) {
        this.logger.debug(`No session at ${this.filePath}`);
        return;
      }
      throw error;
    }

    const parsed = parseStoredSession(raw);
    if (!parsed) {
      this.logger.warn(`Ignoring invalid session file at ${this.filePath}`);
      return;
    }

    this.cachePassword = parsed.cachePassword;
    this.userKeyPassword = parsed.userKeyPassword;
    this.sessionInfo = parsed.session;
    this.telemetryEnabled = parsed.telemetryEnabled;
    this.notify();
  }

  async setUserKeyPassword(userKeyPassword: string): Promise<void> {
    this.userKeyPassword = userKeyPassword;
    await this.persist();
    this.notify();
  }

  async setSessionInfo(info: SessionInfo): Promise<void> {
    this.sessionInfo = info;
    await this.persist();
    this.notify();
  }

  async setTelemetryEnabled(enabled: boolean): Promise<void> {
    this.telemetryEnabled = enabled;
    await this.persist();
  }

  async signOut(): Promise<void> {
    this.userKeyPassword = undefined;
    this.sessionInfo = undefined;
    this.telemetryEnabled = undefined;
    await rm(this.filePath, { force: true });
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private persist(): Promise<void> {
    const next = this.writeQueue.then(() => this.writeSnapshot());
    // Keep the queue alive after a failed write without swallowing the error
    // for the caller of persist().
    this.writeQueue = next.catch(() => undefined);
    return next;
  }

  private async writeSnapshot(): Promise<void> {
    if (!this.userKeyPassword || !this.sessionInfo) {
      return;
    }
    this.cachePassword ??= randomBytes(32).toString('base64');

    const snapshot: StoredSession = {
      cachePassword: this.cachePassword,
      userKeyPassword: this.userKeyPassword,
      session: this.sessionInfo,
      telemetryEnabled: this.telemetryEnabled,
    };

    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });

    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryPath, this.filePath);
    this.logger.debug(`Saved session to ${this.filePath}`);
  }
}

function parseStoredSession(raw: string): StoredSession | undefined {
  try {
    const value = JSON.parse(raw) as Partial<StoredSession>;
    const session = value.session;
    if (
      typeof value.userKeyPassword !== 'string' ||
      typeof session?.uid !== 'string' ||
      typeof session.accessToken !== 'string' ||
      (session.refreshToken !== undefined && typeof session.refreshToken !== 'string')
    ) {
      return undefined;
    }
    return {
      cachePassword: value.cachePassword,
      userKeyPassword: value.userKeyPassword,
      session: {
        uid: session.uid,
        accessToken: session.accessToken,
        ...(session.refreshToken !== undefined && { refreshToken: session.refreshToken }),
      },
      telemetryEnabled: value.telemetryEnabled,
    };
  } catch {
    return undefined;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
