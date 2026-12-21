import { CryptoProxy } from '@protontech/crypto';
import { Api as CryptoApi } from '@protontech/crypto/proxy/endpoint/api.ts';
import { computeKeyPassword, generateKeySalt, getRandomSrpVerifier, getSrp } from '@protontech/crypto/srp';

import type { AppConfig } from '../config';
import type { ConsoleLogger } from '../logger';
import { ApiClient, initAccount } from '../vendor/proton-account';
import type { FileSessionCredentials } from './session';

let cryptoInitialized = false;

/**
 * Initializes the process-wide Proton crypto endpoint exactly once.
 */
export function initCrypto(): void {
  if (cryptoInitialized) {
    return;
  }
  CryptoApi.init({});
  CryptoProxy.setEndpoint(new CryptoApi(), (endpoint) => endpoint.clearKeyStore());
  cryptoInitialized = true;
}

/**
 * Wires the authenticated API client and the incubating account module.
 */
export async function initAccountContext(
  config: AppConfig,
  credentials: FileSessionCredentials,
  logger: ConsoleLogger,
) {
  initCrypto();

  const apiClient = new ApiClient({
    baseUrl: config.proton.baseUrl,
    appVersion: config.proton.appVersion,
    credentials,
    logger,
  });

  const account = await initAccount({
    authClientId: config.proton.authClientId,
    apiClient,
    credentials,
    cryptoProxy: CryptoProxy,
    srpApi: { computeKeyPassword, generateKeySalt, getRandomSrpVerifier, getSrp },
    logger,
    accountUrl: config.proton.accountUrl,
  });

  return account;
}
