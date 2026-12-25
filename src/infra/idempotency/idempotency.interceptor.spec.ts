import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { IdempotencyInterceptor } from './idempotency.interceptor';
import { IdempotencyService } from './idempotency.service';

import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

interface Harness {
  interceptor: IdempotencyInterceptor;
  redis: FakeRedis;
  reply: { headers: Record<string, string>; header: (name: string, value: string) => unknown };
}

function setup(redis = new FakeRedis()): Harness {
  const service = new IdempotencyService(redis, createMockLogger(), makeTestEnv());
  const reply = {
    headers: {} as Record<string, string>,
    header(name: string, value: string) {
      reply.headers[name] = value;
      return reply;
    },
  };
  return { interceptor: new IdempotencyInterceptor(service), redis, reply };
}

function contextFor(request: Partial<FastifyRequest>, reply: Harness['reply']): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => reply as unknown as FastifyReply,
    }),
  } as unknown as ExecutionContext;
}

function nextReturning(value: unknown): CallHandler {
  return { handle: () => of(value) };
}

const POST_REQUEST: Partial<FastifyRequest> = {
  method: 'POST',
  url: '/api/v1/users',
  routeOptions: { url: '/api/v1/users' } as FastifyRequest['routeOptions'],
  headers: { 'idempotency-key': 'abc-123' },
  ip: '127.0.0.1',
  body: { email: 'new@example.com' },
};

describe('IdempotencyInterceptor', () => {
  it('passes through non-http contexts', async () => {
    const { interceptor } = setup();
    const context = { getType: () => 'rpc' } as unknown as ExecutionContext;

    await expect(firstValueFrom(interceptor.intercept(context, nextReturning('ok')))).resolves.toBe(
      'ok',
    );
  });

  it('passes through mutating requests without an idempotency key', async () => {
    const { interceptor, redis } = setup();
    const request = { ...POST_REQUEST, headers: {} };

    await expect(
      firstValueFrom(interceptor.intercept(contextFor(request, redisReply()), nextReturning('ok'))),
    ).resolves.toBe('ok');
    expect(redis.keys()).toEqual([]);
  });

  it('passes through read requests even when the header is present', async () => {
    const { interceptor, redis } = setup();
    const request = { ...POST_REQUEST, method: 'GET' };

    await expect(
      firstValueFrom(interceptor.intercept(contextFor(request, redisReply()), nextReturning('ok'))),
    ).resolves.toBe('ok');
    expect(redis.keys()).toEqual([]);
  });

  it('rejects overlong idempotency keys', () => {
    const { interceptor, reply } = setup();
    const request = {
      ...POST_REQUEST,
      headers: { 'idempotency-key': 'x'.repeat(256) },
    };

    expect(() => interceptor.intercept(contextFor(request, reply), nextReturning('ok'))).toThrow(
      AppError,
    );
  });

  it('executes once, caches the response and replays it on retry', async () => {
    const { interceptor, reply } = setup();
    const handler = vi.fn(() => of({ data: { id: 'user-1' } }));
    const next: CallHandler = { handle: handler };

    const first = await firstValueFrom(
      interceptor.intercept(contextFor(POST_REQUEST, reply), next),
    );
    const second = await firstValueFrom(
      interceptor.intercept(contextFor(POST_REQUEST, reply), next),
    );

    expect(first).toEqual({ data: { id: 'user-1' } });
    expect(second).toEqual({ data: { id: 'user-1' } });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(reply.headers['idempotency-replayed']).toBe('true');
  });

  it('rejects the same key with a different payload', async () => {
    const { interceptor, reply } = setup();
    await firstValueFrom(
      interceptor.intercept(contextFor(POST_REQUEST, reply), nextReturning({ data: 1 })),
    );

    const error = await firstValueFrom(
      interceptor.intercept(
        contextFor({ ...POST_REQUEST, body: { email: 'different@example.com' } }, reply),
        nextReturning({ data: 2 }),
      ),
    ).catch((error_: unknown) => error_);

    expect(error).toMatchObject({ status: 409, code: ERROR_CODES.IDEMPOTENCY_KEY_REUSED });
  });

  it('releases the key when the handler fails so clients can retry', async () => {
    const { interceptor, redis } = setup();
    const failing: CallHandler = { handle: () => throwError(() => new Error('handler failed')) };

    const error = await firstValueFrom(
      interceptor.intercept(contextFor(POST_REQUEST, redisReply()), failing),
    ).catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(Error);
    expect(redis.keys()).toEqual([]);

    const retry = await firstValueFrom(
      interceptor.intercept(contextFor(POST_REQUEST, redisReply()), nextReturning({ data: 'ok' })),
    );
    expect(retry).toEqual({ data: 'ok' });
  });

  it('reports in-progress duplicates as 409', async () => {
    const { interceptor, reply } = setup();
    const started = interceptor.intercept(contextFor(POST_REQUEST, reply), nextReturning('first'));
    const firstPromise = firstValueFrom(started);

    const error = await firstValueFrom(
      interceptor.intercept(contextFor(POST_REQUEST, reply), nextReturning('second')),
    ).catch((error_: unknown) => error_);
    await firstPromise;

    expect(error).toMatchObject({ status: 409, code: ERROR_CODES.IDEMPOTENCY_IN_PROGRESS });
  });

  it('continues without replay protection when Redis is unavailable', async () => {
    const redis = new FakeRedis({ unavailable: true });
    const { interceptor, reply } = setup(redis);

    await expect(
      firstValueFrom(interceptor.intercept(contextFor(POST_REQUEST, reply), nextReturning('ok'))),
    ).resolves.toBe('ok');
  });

  it('keys authenticated requests by user id', async () => {
    const { interceptor, redis } = setup();
    const request = {
      ...POST_REQUEST,
      user: { id: 'user-9', email: 'u@example.com', roles: ['user'] },
    };

    await firstValueFrom(
      interceptor.intercept(contextFor(request, redisReply()), nextReturning('ok')),
    );

    expect(redis.keys()).toHaveLength(1);
  });
});

function redisReply(): Harness['reply'] {
  const reply = {
    headers: {} as Record<string, string>,
    header(name: string, value: string) {
      reply.headers[name] = value;
      return reply;
    },
  };
  return reply;
}
