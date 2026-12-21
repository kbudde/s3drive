import { describe, expect, test } from 'bun:test';

import { Metrics } from './metrics';

describe('Metrics', () => {
  test('records HTTP, S3 and Drive API observations once', async () => {
    const metrics = new Metrics({ defaultMetrics: false });

    const finishHttp = metrics.startHttpRequest('GET');
    finishHttp('200');
    finishHttp('500'); // a second call must not double count

    metrics.startS3Request('PutObject')('200');
    metrics.startDriveApiRequest('POST')('422');

    const text = await metrics.render();
    expect(text).toContain('s3drive_http_requests_total{method="GET",status="200",app="s3drive"} 1');
    expect(text).not.toContain('status="500"');
    expect(text).toContain('s3drive_http_requests_in_flight{app="s3drive"} 0');
    expect(text).toContain('s3drive_s3_requests_total{operation="PutObject",status="200",app="s3drive"} 1');
    expect(text).toContain('s3drive_drive_api_requests_total{method="POST",status="422",app="s3drive"} 1');
  });

  test('counts in-flight requests until they finish', async () => {
    const metrics = new Metrics({ defaultMetrics: false });
    const finish = metrics.startHttpRequest('PUT');

    expect(await metrics.render()).toContain('s3drive_http_requests_in_flight{app="s3drive"} 1');
    finish('200');
    expect(await metrics.render()).toContain('s3drive_http_requests_in_flight{app="s3drive"} 0');
  });

  test('exposes runtime metrics by default', async () => {
    const metrics = new Metrics();
    expect(await metrics.render()).toContain('process_cpu_seconds_total');
  });
});
