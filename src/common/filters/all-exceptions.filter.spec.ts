/* eslint-disable promise/valid-params -- ExceptionFilter.catch is not Promise.prototype.catch */
import { describe, expect, it } from 'vitest';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { createMockLogger } from '@/testing/mock-logger';

import { AllExceptionsFilter } from './all-exceptions.filter';

import type { ArgumentsHost } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

interface FakeReply {
  statusCode: number;
  headers: Record<string, string>;
  sent: boolean;
  body: unknown;
  header: (name: string, value: string) => FakeReply;
  status: (code: number) => FakeReply;
  send: (payload: unknown) => FakeReply;
}

function createHost(reply: FakeReply, request: Partial<FastifyRequest> = {}) {
  const fullRequest: Partial<FastifyRequest> = {
    id: 'req-123',
    method: 'POST',
    url: '/api/v1/auth/login',
    ...request,
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => fullRequest,
      getResponse: () => reply,
    }),
  } as unknown as ArgumentsHost;
  return host;
}

function createReply(sent = false): FakeReply {
  const reply: FakeReply = {
    statusCode: 200,
    headers: {},
    sent,
    body: undefined,
    header(name: string, value: string) {
      reply.headers[name] = value;
      return reply;
    },
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(payload: unknown) {
      reply.body = payload;
      reply.sent = true;
      return reply;
    },
  };
  return reply;
}

describe('AllExceptionsFilter', () => {
  it('serializes AppError responses with requestId and extra headers', () => {
    const logger = createMockLogger();
    const filter = new AllExceptionsFilter(logger);
    const reply = createReply();

    filter.catch(
      AppError.badRequest(ERROR_CODES.VALIDATION_ERROR, 'Bad input', [{ path: 'x' }]),
      createHost(reply),
    );

    expect(reply.statusCode).toBe(400);
    expect(reply.body).toEqual({
      error: {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Bad input',
        details: [{ path: 'x' }],
        requestId: 'req-123',
      },
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'req-123',
        method: 'POST',
        url: '/api/v1/auth/login',
        status: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
        err: 'Bad input',
      }),
      'request rejected',
    );
  });

  it('applies headers carried by the error', () => {
    const filter = new AllExceptionsFilter(createMockLogger());
    const reply = createReply();

    filter.catch(AppError.tooManyRequests(5), createHost(reply));

    expect(reply.statusCode).toBe(429);
    expect(reply.headers).toEqual({ 'Retry-After': '5' });
  });

  it('hides internals for unknown errors and logs them at error level', () => {
    const logger = createMockLogger();
    const filter = new AllExceptionsFilter(logger);
    const reply = createReply();

    filter.catch(new Error('connection string leaked'), createHost(reply));

    expect(reply.statusCode).toBe(500);
    expect(reply.body).toEqual({
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Internal server error',
        requestId: 'req-123',
      },
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ERROR_CODES.INTERNAL_ERROR,
        err: 'connection string leaked',
        stack: expect.any(String),
      }),
      'request failed',
    );
  });

  it('does not write again when the reply was already sent', () => {
    const logger = createMockLogger();
    const filter = new AllExceptionsFilter(logger);
    const reply = createReply(true);
    const send = reply.send;

    filter.catch(new Error('late failure'), createHost(reply));

    expect(reply.body).toBeUndefined();
    expect(reply.statusCode).toBe(200);
    expect(send).toBeTypeOf('function');
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('stringifies non-error exceptions in logs', () => {
    const logger = createMockLogger();
    const filter = new AllExceptionsFilter(logger);

    filter.catch('raw string failure', createHost(createReply()));

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'raw string failure', stack: undefined }),
      'request failed',
    );
  });
});
