import type { Logger as DriveLogger, MetricEvent, Telemetry } from '@protontech/drive-sdk';

import type { LogLevel } from './config';
import type { Logger } from './vendor/proton-account';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export class ConsoleLogger implements Logger {
  constructor(
    private readonly level: LogLevel = 'info',
    private readonly name = 's3drive',
  ) {}

  debug(message: string, ...args: unknown[]): void {
    this.log('debug', message, args);
  }

  info(message: string, ...args: unknown[]): void {
    this.log('info', message, args);
  }

  warn(message: string, ...args: unknown[]): void {
    this.log('warn', message, args);
  }

  error(message: string, ...args: unknown[]): void {
    this.log('error', message, args);
  }

  private log(level: LogLevel, message: string, args: unknown[]): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) {
      return;
    }
    const line = `[${this.name}] ${level.toUpperCase()} ${message}`;
    const write = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    write(line, ...args.map((arg) => this.formatArg(arg)));
  }

  /**
   * Keeps error output readable: one-line summaries by default, full stacks
   * only in debug mode.
   */
  private formatArg(arg: unknown): unknown {
    if (!(arg instanceof Error)) {
      return arg;
    }
    const code = (arg as { code?: unknown }).code;
    const summary = `${arg.name}: ${arg.message}${code === undefined ? '' : ` (code ${String(code)})`}`;
    return this.level === 'debug' && arg.stack ? `${summary}\n${arg.stack}` : summary;
  }
}

/**
 * Routes the Drive SDK telemetry into our logger.
 *
 * The SDK logs routine work (every API request, every folder iteration) at
 * INFO, which floods the log during listings. INFO is therefore mapped to
 * DEBUG: warnings and errors stay visible at the default level, and
 * S3DRIVE_LOG_LEVEL=debug shows everything.
 */
export class DriveTelemetry implements Telemetry<MetricEvent> {
  constructor(private readonly logger: Logger) {}

  getLogger(name: string): DriveLogger {
    return {
      debug: (message) => this.logger.debug(`[${name}] ${message}`),
      info: (message) => this.logger.debug(`[${name}] ${message}`),
      warn: (message) => this.logger.warn(`[${name}] ${message}`),
      error: (message, error) => this.logger.error(`[${name}] ${message}`, error),
    };
  }

  recordMetric(event: MetricEvent): void {
    this.logger.debug(`[metric] ${event.eventName}`);
  }
}
