import { describe, expect, it } from 'vitest';

import { AppError, isAppError } from './app-error';
import { ERROR_CODES } from './error-codes';

describe('AppError', () => {
  it('carries status, code, message, details and headers', () => {
    const error = new AppError(422, ERROR_CODES.VALIDATION_ERROR, 'Bad input', {
      details: [{ field: 'email' }],
      headers: { 'X-Test': '1' },
    });

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
    expect(error.name).toBe('AppError');
    expect(error.status).toBe(422);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.message).toBe('Bad input');
    expect(error.details).toEqual([{ field: 'email' }]);
    expect(error.headers).toEqual({ 'X-Test': '1' });
  });

  it('preserves an optional cause', () => {
    const cause = new Error('root');
    const error = AppError.internal('boom', cause);

    expect(error.cause).toBe(cause);
    expect(error.status).toBe(500);
    expect(error.code).toBe('INTERNAL_ERROR');
  });

  it('builds each factory with the expected status and code', () => {
    expect(AppError.badRequest(ERROR_CODES.BAD_REQUEST, 'bad', { a: 1 })).toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'bad',
      details: { a: 1 },
    });
    expect(AppError.unauthorized()).toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    });
    expect(AppError.unauthorized(ERROR_CODES.TOKEN_EXPIRED, 'expired')).toMatchObject({
      status: 401,
      code: 'TOKEN_EXPIRED',
      message: 'expired',
    });
    expect(AppError.forbidden()).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(AppError.notFound('User')).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      message: 'User not found',
    });
    expect(AppError.notFound()).toMatchObject({ message: 'Resource not found' });
    expect(AppError.conflict(ERROR_CODES.CONFLICT, 'taken')).toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'taken',
    });
    expect(AppError.payloadTooLarge()).toMatchObject({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Payload too large',
    });
    expect(AppError.unsupportedMediaType()).toMatchObject({
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
    });
    expect(AppError.serviceUnavailable()).toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('rounds Retry-After up to at least one second', () => {
    expect(AppError.tooManyRequests(0.2).headers).toEqual({ 'Retry-After': '1' });
    expect(AppError.tooManyRequests(3).headers).toEqual({ 'Retry-After': '3' });
    expect(AppError.tooManyRequests(2.1).headers).toEqual({ 'Retry-After': '3' });
    expect(AppError.tooManyRequests(5, 'Slow down')).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Slow down',
    });
  });

  it('detects AppError instances', () => {
    expect(isAppError(AppError.notFound())).toBe(true);
    expect(isAppError(new Error('nope'))).toBe(false);
    expect(isAppError(null)).toBe(false);
    expect(isAppError({ status: 404 })).toBe(false);
  });
});
