export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type ProtonConfig = {
  /** API host, e.g. drive-api.proton.me */
  baseUrl: string;
  /** Web login host, e.g. account.proton.me */
  accountUrl: string;
  /** Honest third-party app identifier sent as x-pm-appversion. */
  appVersion: string;
  /** OAuth client id used by the web sign-in flow. */
  authClientId: string;
};

export type AppConfig = {
  port: number;
  /** Path inside the Proton Drive used as the service root, e.g. "s3/". */
  root: string;
  accessKey?: string;
  secretKey?: string;
  /** Where the Proton session JSON lives. Must be writable: refresh tokens rotate. */
  sessionPath: string;
  /** Directory for the Drive entity/crypto caches. */
  cacheDir: string;
  logLevel: LogLevel;
  proton: ProtonConfig;
};

const DEFAULT_APP_VERSION = 'external-drive-s3drive@0.1.0-alpha';

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  return {
    port: parsePort(env['PORT']),
    root: normalizeRoot(env['S3DRIVE_ROOT'] ?? 's3/'),
    accessKey: env['S3DRIVE_ACCESS_KEY'],
    secretKey: env['S3DRIVE_SECRET_KEY'],
    sessionPath: env['S3DRIVE_SESSION_PATH'] ?? '.s3drive/auth-session.json',
    cacheDir: env['S3DRIVE_CACHE_DIR'] ?? '.s3drive/cache',
    logLevel: parseLogLevel(env['S3DRIVE_LOG_LEVEL']),
    proton: {
      baseUrl: env['PROTON_DRIVE_BASE_URL'] ?? 'drive-api.proton.me',
      accountUrl: env['PROTON_ACCOUNT_URL'] ?? 'account.proton.me',
      appVersion: env['S3DRIVE_APP_VERSION'] ?? DEFAULT_APP_VERSION,
      authClientId: env['S3DRIVE_AUTH_CLIENT_ID'] ?? 'external-drive',
    },
  };
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === '') {
    return 8080;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${value}`);
  }
  return port;
}

function normalizeRoot(value: string): string {
  const root = value.replace(/^\/+/, '').replace(/\/+$/, '');
  if (root.split('/').includes('..')) {
    throw new Error(`Invalid S3DRIVE_ROOT: ${value}`);
  }
  return root === '' ? '' : `${root}/`;
}

function parseLogLevel(value: string | undefined): LogLevel {
  const level = value?.toLowerCase() ?? 'info';
  if (level === 'debug' || level === 'info' || level === 'warn' || level === 'error') {
    return level;
  }
  throw new Error(`Invalid S3DRIVE_LOG_LEVEL: ${value}`);
}
