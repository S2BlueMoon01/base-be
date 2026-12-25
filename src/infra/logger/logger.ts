import { format } from 'node:util';

import pino, { type DestinationStream, type Logger } from 'pino';

import { requestContext } from '@/common/helpers/request-context';
import type { AppLogger } from '@/common/logger/app-logger';

import type { LoggerService } from '@nestjs/common';

export const NEST_LOGGER = Symbol('NEST_LOGGER');

export interface PinoLoggerOptions {
  level: string;
  pretty: boolean;
  destination?: DestinationStream;
}

const REDACT_PATHS = [
  'password',
  'newPassword',
  'passwordHash',
  'refreshToken',
  'accessToken',
  'token',
  'authorization',
  'req.headers.authorization',
  'req.headers.cookie',
  '*.password',
  '*.passwordHash',
  '*.refreshToken',
  '*.accessToken',
  '*.token',
  '*.authorization',
];

export function createPinoLogger(options: PinoLoggerOptions): Logger {
  const config = {
    level: options.level,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    mixin(): Record<string, unknown> {
      const context = requestContext.get();
      if (context === undefined) {
        return {};
      }
      return context.userId === undefined
        ? { requestId: context.requestId }
        : { requestId: context.requestId, userId: context.userId };
    },
  };

  if (options.destination !== undefined) {
    return pino(config, options.destination);
  }
  if (options.pretty) {
    return pino({
      ...config,
      transport: {
        target: 'pino-pretty',
        options: { singleLine: true, translateTime: 'SYS:standard' },
      },
    });
  }
  return pino(config);
}

export class PinoAppLogger implements AppLogger {
  constructor(private readonly logger: Logger) {}

  debug(meta: Record<string, unknown>, message: string): void {
    this.logger.debug(meta, message);
  }

  info(meta: Record<string, unknown>, message: string): void {
    this.logger.info(meta, message);
  }

  warn(meta: Record<string, unknown>, message: string): void {
    this.logger.warn(meta, message);
  }

  error(meta: Record<string, unknown>, message: string): void {
    this.logger.error(meta, message);
  }

  nestAdapter(): NestLoggerAdapter {
    return new NestLoggerAdapter(this.logger);
  }
}

function stringifyMessage(message: unknown): string {
  if (typeof message === 'string') {
    return message;
  }
  if (message instanceof Error) {
    return message.message;
  }
  return format('%o', message);
}

export class NestLoggerAdapter implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, context?: string): void {
    this.logger.info({ context }, stringifyMessage(message));
  }

  error(message: unknown, stackOrContext?: string, context?: string): void {
    const resolvedStack = context === undefined ? undefined : stackOrContext;
    const resolvedContext = context ?? stackOrContext;
    this.logger.error(
      { context: resolvedContext, stack: resolvedStack },
      stringifyMessage(message),
    );
  }

  warn(message: unknown, context?: string): void {
    this.logger.warn({ context }, stringifyMessage(message));
  }

  debug(message: unknown, context?: string): void {
    this.logger.debug({ context }, stringifyMessage(message));
  }

  verbose(message: unknown, context?: string): void {
    this.logger.trace({ context }, stringifyMessage(message));
  }

  fatal(message: unknown, context?: string): void {
    this.logger.fatal({ context }, stringifyMessage(message));
  }
}
