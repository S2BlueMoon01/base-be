import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';

import { mapError } from './error-mapper';

function prismaError(code: string): Error {
  return Object.assign(new Error(`prisma ${code}`), {
    name: 'PrismaClientKnownRequestError',
    code,
  });
}

describe('mapError', () => {
  it('maps AppError instances preserving status, code, details and headers', () => {
    const error = AppError.tooManyRequests(12.2, 'Slow down');

    expect(mapError(error)).toEqual({
      status: 429,
      code: ERROR_CODES.RATE_LIMITED,
      message: 'Slow down',
      details: undefined,
      headers: { 'Retry-After': '13' },
      logLevel: 'warn',
    });
  });

  it('logs server-side AppErrors at error level', () => {
    expect(mapError(AppError.internal('boom', new Error('cause')))).toMatchObject({
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      logLevel: 'error',
    });
  });

  it('maps ZodValidationException issues to VALIDATION_ERROR details', () => {
    const parsed = z.object({ email: z.email() }).safeParse({ email: 'not-an-email' });
    const exception = new ZodValidationException(parsed.error);

    const mapped = mapError(exception);

    expect(mapped).toMatchObject({
      status: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Validation failed',
      logLevel: 'warn',
    });
    expect(mapped.details).toEqual([
      expect.objectContaining({ path: 'email', message: expect.any(String) }),
    ]);
  });

  it('maps ZodValidationException without comparable issues to an empty details field', () => {
    const mapped = mapError(new ZodValidationException(undefined));

    expect(mapped).toMatchObject({ status: 400, code: ERROR_CODES.VALIDATION_ERROR });
    expect(mapped.details).toBeUndefined();
  });

  it('normalizes malformed issue entries defensively', () => {
    const exception = new ZodValidationException({
      issues: [null, 'nope', { path: [0, 'name'], message: 'Bad', code: 42 }],
    });

    const mapped = mapError(exception);

    expect(mapped.details).toEqual([{ path: '0.name', code: 'custom', message: 'Bad' }]);
  });

  it('maps plain ZodError instances like validation failures', () => {
    const parsed = z.object({ age: z.number().int() }).safeParse({ age: 'x' });

    const mapped = mapError(parsed.error);

    expect(mapped).toMatchObject({ status: 400, code: ERROR_CODES.VALIDATION_ERROR });
  });

  it('maps Nest HttpExceptions using their status and response message', () => {
    expect(mapError(new ForbiddenException('Nope'))).toMatchObject({
      status: 403,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Nope',
      logLevel: 'warn',
    });
    expect(mapError(new NotFoundException('Missing thing'))).toMatchObject({
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
      message: 'Missing thing',
    });
    expect(mapError(new BadRequestException('Plain reason'))).toMatchObject({
      status: 400,
      code: ERROR_CODES.BAD_REQUEST,
      message: 'Plain reason',
    });
  });

  it('joins array messages into a readable string and keeps details', () => {
    const mapped = mapError(new BadRequestException(['a is wrong', 'b is wrong']));

    expect(mapped.message).toBe('a is wrong, b is wrong');
    expect(
      mapError(new BadRequestException({ message: ['a is wrong', 'b is wrong'] })),
    ).toMatchObject({
      status: 400,
      message: 'a is wrong, b is wrong',
      details: ['a is wrong', 'b is wrong'],
    });
  });

  it('maps unknown HttpException statuses to HTTP_ERROR and 5xx to INTERNAL_ERROR', () => {
    expect(mapError(new HttpException('teapot', 418))).toMatchObject({
      status: 418,
      code: ERROR_CODES.HTTP_ERROR,
      message: 'teapot',
    });
    expect(mapError(new InternalServerErrorException('db exploded'))).toMatchObject({
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      logLevel: 'error',
    });
  });

  it('maps Fastify content errors to payload and media-type codes', () => {
    expect(
      mapError({ statusCode: 413, code: 'FST_ERR_CTP_BODY_TOO_LARGE', message: 'raw' }),
    ).toMatchObject({ status: 413, code: ERROR_CODES.PAYLOAD_TOO_LARGE });
    expect(
      mapError({ statusCode: 400, code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE', message: 'raw' }),
    ).toMatchObject({ status: 415, code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE });
    expect(mapError({ statusCode: 400, code: 'FST_ERR_CTP_INVALID_JSON_BODY' })).toMatchObject({
      status: 400,
      code: ERROR_CODES.BAD_REQUEST,
    });
    expect(mapError({ statusCode: 503, code: 'FST_ERR_FASTIFY_DOWN' })).toMatchObject({
      status: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      logLevel: 'error',
    });
    expect(mapError({ statusCode: 418, code: 'FST_ERR_IM_A_TEAPOT' })).toMatchObject({
      status: 418,
      code: ERROR_CODES.HTTP_ERROR,
    });
  });

  it('maps known Prisma request errors to client errors', () => {
    expect(mapError(prismaError('P2002'))).toMatchObject({
      status: 409,
      code: ERROR_CODES.CONFLICT,
    });
    expect(mapError(prismaError('P2025'))).toMatchObject({
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
    expect(mapError(prismaError('P2003'))).toMatchObject({
      status: 409,
      code: ERROR_CODES.CONFLICT,
    });
    expect(mapError(prismaError('P1001'))).toMatchObject({
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      logLevel: 'error',
    });
  });

  it('falls back to a safe internal error for unknown values without leaking details', () => {
    expect(mapError(new Error('secret database credentials in message'))).toEqual({
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Internal server error',
      logLevel: 'error',
    });
    expect(mapError('a string')).toMatchObject({ status: 500 });
    expect(mapError({ statusCode: 200 })).toMatchObject({ status: 500 });
  });
});
