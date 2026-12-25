import { ERROR_CODES, type ErrorCode } from './error-codes';

export interface AppErrorOptions {
  cause?: unknown;
  details?: unknown;
  headers?: Record<string, string>;
}

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly headers?: Record<string, string>;

  constructor(status: number, code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.headers = options.headers;
  }

  static badRequest(code: ErrorCode, message: string, details?: unknown): AppError {
    return new AppError(400, code, message, { details });
  }

  static unauthorized(
    code: ErrorCode = ERROR_CODES.UNAUTHORIZED,
    message = 'Authentication required',
  ): AppError {
    return new AppError(401, code, message);
  }

  static forbidden(message = 'You do not have permission to perform this action'): AppError {
    return new AppError(403, ERROR_CODES.FORBIDDEN, message);
  }

  static notFound(resource = 'Resource'): AppError {
    return new AppError(404, ERROR_CODES.NOT_FOUND, `${resource} not found`);
  }

  static conflict(code: ErrorCode, message: string): AppError {
    return new AppError(409, code, message);
  }

  static tooManyRequests(retryAfterSec: number, message = 'Too many requests'): AppError {
    return new AppError(429, ERROR_CODES.RATE_LIMITED, message, {
      headers: { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSec))) },
    });
  }

  static payloadTooLarge(message = 'Payload too large'): AppError {
    return new AppError(413, ERROR_CODES.PAYLOAD_TOO_LARGE, message);
  }

  static unsupportedMediaType(message = 'Unsupported media type'): AppError {
    return new AppError(415, ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, message);
  }

  static serviceUnavailable(message = 'Service temporarily unavailable'): AppError {
    return new AppError(503, ERROR_CODES.SERVICE_UNAVAILABLE, message);
  }

  static internal(message = 'Internal server error', cause?: unknown): AppError {
    return new AppError(500, ERROR_CODES.INTERNAL_ERROR, message, { cause });
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
