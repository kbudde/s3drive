import type {
  ProtonDriveHTTPClient,
  ProtonDriveHTTPClientBlobRequest,
  ProtonDriveHTTPClientJsonRequest,
} from '@protontech/drive-sdk';

import type { ApiClient } from '../vendor/proton-account';

/**
 * Drive SDK HTTP client on top of the authenticated Proton account API client.
 */
export class DriveHTTPClient implements ProtonDriveHTTPClient {
  constructor(
    private readonly apiClient: ApiClient,
    private readonly logger?: { debug(message: string): void },
  ) {}

  async fetchJson(options: ProtonDriveHTTPClientJsonRequest): Promise<Response> {
    return this.apiClient.authenticatedRequest(options.url, {
      method: options.method,
      ...(options.json !== undefined ? { json: options.json } : {}),
      ...(options.body !== undefined && options.json === undefined ? { body: options.body } : {}),
      headers: options.headers,
      timeout: options.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      throwHttpErrors: false,
    });
  }

  async fetchBlob(options: ProtonDriveHTTPClientBlobRequest): Promise<Response> {
    this.logger?.debug(`${options.method} ${options.url}`);
    return this.apiClient.authenticatedRequest(options.url, {
      method: options.method,
      ...(options.body !== undefined ? { body: options.body } : {}),
      headers: options.headers,
      timeout: options.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      throwHttpErrors: false,
    });
  }
}
