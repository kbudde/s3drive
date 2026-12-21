import path from 'node:path';
import { CryptoProxy } from '@protontech/crypto';
import type { CachedCryptoMaterial } from '@protontech/drive-sdk';
import { MemoryCache, OpenPGPCryptoWithCryptoProxy, ProtonDriveClient } from '@protontech/drive-sdk';

import { initAccountContext } from '../auth/account';
import type { FileSessionCredentials } from '../auth/session';
import type { AppConfig } from '../config';
import { type ConsoleLogger, DriveTelemetry } from '../logger';
import type { Metrics } from '../metrics';
import { DriveAccountAdapter } from './account';
import { SQLiteCache } from './cache';
import { MemoryEventIdProvider } from './events';
import { DriveHTTPClient } from './http-client';
import { getOrCreateClientUid } from './uid';

export type DriveContext = Awaited<ReturnType<typeof createDriveContext>>;

/**
 * Creates the authenticated Proton Drive client and its support objects.
 */
export async function createDriveContext(
  config: AppConfig,
  credentials: FileSessionCredentials,
  logger: ConsoleLogger,
  metrics?: Metrics,
) {
  const account = await initAccountContext(config, credentials, logger);
  const clientUid = await getOrCreateClientUid(config.cacheDir);
  const entitiesCache = new SQLiteCache(path.join(config.cacheDir, 'entities.sqlite'));
  const eventsProvider = new MemoryEventIdProvider();

  const client = new ProtonDriveClient({
    config: { baseUrl: config.proton.baseUrl, clientUid },
    httpClient: new DriveHTTPClient(account.apiClient, logger, metrics),
    entitiesCache,
    cryptoCache: new MemoryCache<CachedCryptoMaterial>(),
    telemetry: new DriveTelemetry(logger),
    account: new DriveAccountAdapter(account.addresses),
    openPGPCryptoModule: new OpenPGPCryptoWithCryptoProxy(CryptoProxy),
    srpModule: account.srp,
    latestEventIdProvider: eventsProvider,
  });

  return { client, entitiesCache, eventsProvider, ...account };
}
