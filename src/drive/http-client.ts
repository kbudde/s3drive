import type {
  ProtonDriveHTTPClient,
  ProtonDriveHTTPClientBlobRequest,
  ProtonDriveHTTPClientJsonRequest,
} from '@protontech/drive-sdk';

import type { Metrics } from '../metrics';
import type { ApiClient } from '../vendor/proton-account';

/**
 * Drive SDK HTTP client on top of the authenticated Proton account API client.
 */
export class DriveHTTPClient implements ProtonDriveHTTPClient {
  constructor(
    private readonly apiClient: ApiClient,
    private readonly logger?: { debug(message: string): void },
    private readonly metrics?: Metrics,
  ) {}

  async fetchJson(options: ProtonDriveHTTPClientJsonRequest): Promise<Response> {
    return this.request(options.method, options.url, {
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
    return this.request(options.method, options.url, {
      method: options.method,
      ...(options.body !== undefined ? { body: options.body } : {}),
      headers: options.headers,
      timeout: options.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      throwHttpErrors: false,
    });
  }

  private async request(
    method: string,
    url: string,
    options: Parameters<ApiClient['authenticatedRequest']>[1],
  ): Promise<Response> {
    const finish = this.metrics?.startDriveApiRequest(method);
    let status = 'error';
    try {
      const response = await this.apiClient.authenticatedRequest(url, options);
      status = String(response.status);
      return response;
    } finally {
      finish?.(status);
    }
  }
}
