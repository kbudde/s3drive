import { FileSessionCredentials } from './auth/session';
import { loadConfig } from './config';
import { ProtonDriveBackend } from './drive/backend';
import { createDriveContext } from './drive/client';
import { ConsoleLogger } from './logger';
import { Metrics } from './metrics';
import { S3Service } from './s3/service';
import { errorXml } from './s3/xml';

const config = loadConfig();
const logger = new ConsoleLogger(config.logLevel);
const metrics = new Metrics();

if (!config.accessKey || !config.secretKey) {
  throw new Error('S3DRIVE_ACCESS_KEY and S3DRIVE_SECRET_KEY are required');
}

const credentials = new FileSessionCredentials(config.sessionPath, logger);

/**
 * The service is created lazily so the pod can start (and accept a one-time
 * browser login via `kubectl exec`) before a Proton session exists.
 */
class AppState {
  private servicePromise: Promise<S3Service> | undefined;

  async getService(): Promise<S3Service | undefined> {
    if (!credentials.isLoggedIn()) {
      await credentials.load();
      if (!credentials.isLoggedIn()) {
        return undefined;
      }
    }

    this.servicePromise ??= this.createService().catch((error: unknown) => {
      this.servicePromise = undefined;
      throw error;
    });
    return this.servicePromise;
  }

  private async createService(): Promise<S3Service> {
    logger.info(`Initializing Proton Drive backend (root: ${config.root || '/'})`);
    const drive = await createDriveContext(config, credentials, logger, metrics);
    const backend = new ProtonDriveBackend(drive.client, config);
    const service = new S3Service({
      backend,
      credentials: { accessKey: config.accessKey ?? '', secretKey: config.secretKey ?? '' },
      stagingDir: `${config.cacheDir}/staging`,
      deleteMode: 'trash',
      region: 'us-east-1',
      metrics,
    });
    await service.init();
    logger.info('Proton Drive backend is ready');
    return service;
  }
}

const state = new AppState();

const server = Bun.serve({
  port: config.port,
  hostname: '0.0.0.0',
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/healthz') {
      return new Response('ok\n', { headers: { 'content-type': 'text/plain' } });
    }

    if (url.pathname === '/metrics') {
      if (request.method !== 'GET') {
        return new Response('method not allowed\n', { status: 405, headers: { allow: 'GET' } });
      }
      return new Response(await metrics.render(), { headers: { 'content-type': metrics.contentType } });
    }

    if (url.pathname === '/readyz') {
      try {
        const service = await state.getService();
        return service
          ? new Response('ok\n', { headers: { 'content-type': 'text/plain' } })
          : new Response('no Proton session\n', { status: 503, headers: { 'content-type': 'text/plain' } });
      } catch (error) {
        logger.error(`Readiness check failed: ${error instanceof Error ? error.message : String(error)}`);
        return new Response('Proton Drive unavailable\n', { status: 503, headers: { 'content-type': 'text/plain' } });
      }
    }

    const finishRequest = metrics.startHttpRequest(request.method);
    let status = 'error';
    try {
      const service = await state.getService();
      if (!service) {
        status = '503';
        return new Response(
          errorXml('ServiceUnavailable', 'No Proton session. Run: bun src/login.ts', url.pathname, crypto.randomUUID()),
          { status: 503, headers: { 'content-type': 'application/xml' } },
        );
      }
      const response = await service.handle(request);
      status = String(response.status);
      return response;
    } catch (error) {
      status = '500';
      logger.error(`Request failed: ${error instanceof Error ? error.message : String(error)}`);
      return new Response(errorXml('InternalError', 'The service is unavailable', url.pathname, crypto.randomUUID()), {
        status: 500,
        headers: { 'content-type': 'application/xml' },
      });
    } finally {
      finishRequest(status);
    }
  },
});

logger.info(`s3drive listening on port ${server.port} (root: ${config.root || '/'})`);
