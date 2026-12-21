import { ConsoleLogger } from '../logger';
import { S3Service } from '../s3/service';
import { FakeDriveBackend } from './fake-backend';

/**
 * Local S3 endpoint backed by the in-memory fake. Used to test real S3
 * clients (boto3, rclone, s3fs) without Proton Drive credentials.
 *
 *   bun src/dev/fake-server.ts
 *   AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
 *     aws --endpoint-url http://127.0.0.1:19000 s3 ls
 */
const port = Number(process.env['PORT'] ?? 19000);
const logger = new ConsoleLogger(process.env['S3DRIVE_LOG_LEVEL'] === 'debug' ? 'debug' : 'warn');

const service = new S3Service({
  backend: new FakeDriveBackend(),
  credentials: { accessKey: 'test', secretKey: 'test' },
  stagingDir: '/tmp/opencode/s3drive-fake/staging',
});
await service.init();

const server = Bun.serve({
  port,
  hostname: '127.0.0.1',
  fetch: (request) => service.handle(request),
});

logger.warn(`fake s3drive listening on http://127.0.0.1:${server.port}`);
