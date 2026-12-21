import { describe, expect, test } from 'bun:test';

import { loadConfig } from './config';

describe('loadConfig', () => {
  test('provides defaults', () => {
    const config = loadConfig({});
    expect(config.port).toBe(8080);
    expect(config.root).toBe('s3/');
    expect(config.sessionPath).toBe('.s3drive/auth-session.json');
    expect(config.cacheDir).toBe('.s3drive/cache');
    expect(config.logLevel).toBe('info');
    expect(config.proton.baseUrl).toBe('drive-api.proton.me');
    expect(config.proton.accountUrl).toBe('account.proton.me');
    expect(config.proton.authClientId).toBe('external-drive');
  });

  test('normalizes the root path', () => {
    expect(loadConfig({ S3DRIVE_ROOT: '/backups/s3/' }).root).toBe('backups/s3/');
    expect(loadConfig({ S3DRIVE_ROOT: 's3' }).root).toBe('s3/');
    expect(loadConfig({ S3DRIVE_ROOT: '/' }).root).toBe('');
  });

  test('rejects a root that escapes the drive root', () => {
    expect(() => loadConfig({ S3DRIVE_ROOT: 's3/../other' })).toThrow('Invalid S3DRIVE_ROOT');
  });

  test('parses the port', () => {
    expect(loadConfig({ PORT: '9000' }).port).toBe(9000);
    expect(() => loadConfig({ PORT: 'nope' })).toThrow('Invalid PORT');
    expect(() => loadConfig({ PORT: '70000' })).toThrow('Invalid PORT');
  });

  test('parses the log level', () => {
    expect(loadConfig({ S3DRIVE_LOG_LEVEL: 'DEBUG' }).logLevel).toBe('debug');
    expect(() => loadConfig({ S3DRIVE_LOG_LEVEL: 'verbose' })).toThrow('Invalid S3DRIVE_LOG_LEVEL');
  });
});
