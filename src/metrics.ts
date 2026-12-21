import { Counter, collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';

// Histogram buckets in seconds: fine-grained for API calls, up to minutes for
// large uploads and downloads.
const DURATION_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300];

export type MetricsOptions = {
  /** Collect process/runtime metrics. Disabled by tests that only check the registry. */
  defaultMetrics?: boolean;
};

/**
 * Prometheus registry and the s3drive metrics.
 *
 * Labels stay low-cardinality on purpose: bucket names, object keys and request
 * IDs are never used as labels.
 */
export class Metrics {
  readonly registry = new Registry();
  readonly contentType: string;

  private readonly httpRequests: Counter<'method' | 'status'>;
  private readonly httpDuration: Histogram<'method'>;
  private readonly httpInFlight: Gauge;
  private readonly s3Requests: Counter<'operation' | 'status'>;
  private readonly s3Duration: Histogram<'operation'>;
  private readonly driveRequests: Counter<'method' | 'status'>;
  private readonly driveDuration: Histogram<'method'>;

  constructor(options: MetricsOptions = {}) {
    this.registry.setDefaultLabels({ app: 's3drive' });

    this.httpRequests = new Counter({
      name: 's3drive_http_requests_total',
      help: 'HTTP requests handled by the S3 endpoint.',
      labelNames: ['method', 'status'],
      registers: [this.registry],
    });
    this.httpDuration = new Histogram({
      name: 's3drive_http_request_duration_seconds',
      help: 'Duration of HTTP requests handled by the S3 endpoint.',
      labelNames: ['method'],
      buckets: DURATION_BUCKETS,
      registers: [this.registry],
    });
    this.httpInFlight = new Gauge({
      name: 's3drive_http_requests_in_flight',
      help: 'HTTP requests currently being handled.',
      registers: [this.registry],
    });
    this.s3Requests = new Counter({
      name: 's3drive_s3_requests_total',
      help: 'S3 operations by name and HTTP status.',
      labelNames: ['operation', 'status'],
      registers: [this.registry],
    });
    this.s3Duration = new Histogram({
      name: 's3drive_s3_request_duration_seconds',
      help: 'Duration of S3 operations by name.',
      labelNames: ['operation'],
      buckets: DURATION_BUCKETS,
      registers: [this.registry],
    });
    this.driveRequests = new Counter({
      name: 's3drive_drive_api_requests_total',
      help: 'Requests to the Proton Drive API.',
      labelNames: ['method', 'status'],
      registers: [this.registry],
    });
    this.driveDuration = new Histogram({
      name: 's3drive_drive_api_request_duration_seconds',
      help: 'Duration of requests to the Proton Drive API.',
      labelNames: ['method'],
      buckets: DURATION_BUCKETS,
      registers: [this.registry],
    });

    if (options.defaultMetrics ?? true) {
      collectDefaultMetrics({ register: this.registry });
    }
    this.contentType = this.registry.contentType;
  }

  /** Starts an HTTP request observation; call the returned function exactly once. */
  startHttpRequest(method: string): (status: string) => void {
    this.httpInFlight.inc();
    const stopTimer = this.httpDuration.labels(method).startTimer();
    let finished = false;
    return (status) => {
      if (finished) {
        return;
      }
      finished = true;
      stopTimer();
      this.httpInFlight.dec();
      this.httpRequests.labels(method, status).inc();
    };
  }

  /** Starts an S3 operation observation; call the returned function exactly once. */
  startS3Request(operation: string): (status: string) => void {
    const stopTimer = this.s3Duration.labels(operation).startTimer();
    let finished = false;
    return (status) => {
      if (finished) {
        return;
      }
      finished = true;
      stopTimer();
      this.s3Requests.labels(operation, status).inc();
    };
  }

  /** Starts a Proton Drive API observation; call the returned function exactly once. */
  startDriveApiRequest(method: string): (status: string) => void {
    const stopTimer = this.driveDuration.labels(method).startTimer();
    let finished = false;
    return (status) => {
      if (finished) {
        return;
      }
      finished = true;
      stopTimer();
      this.driveRequests.labels(method, status).inc();
    };
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}
