import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { RateLimitGuard } from './rate-limit.guard';
import { RateLimitService } from './rate-limit.service';

import type { ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

interface FakeReply {
  statusCode: number;
  headers: Record<string, string>;
  header: (name: string, value: string) => FakeReply;
}

function createReply(): FakeReply {
  const reply: FakeReply = {
    statusCode: 200,
    headers: {},
    header(name: string, value: string) {
      reply.headers[name] = value;
      return reply;
    },
  };
  return reply;
}

function createContext(request: Partial<FastifyRequest>, reply: FakeReply): ExecutionContext {
  const http = {
    getRequest: () => request,
    getResponse: () => reply,
  };
  return {
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => http,
  } as unknown as ExecutionContext;
}

function setup(env = makeTestEnv()) {
  const redis = new FakeRedis();
  const logger = createMockLogger();
  const service = new RateLimitService(redis, logger, env);
  const guard = new RateLimitGuard(service, new Reflector(), env);
  return { redis, guard };
}

describe('RateLimitGuard', () => {
  it('allows requests under the limit and sets rate limit headers', async () => {
    const env = makeTestEnv({ RATE_LIMIT_MAX: '2', RATE_LIMIT_WINDOW_SEC: '30' });
    const { guard } = setup(env);
    const reply = createReply();
    const request = { url: '/api/v1/users', ip: '10.0.0.1', headers: {} };

    await expect(guard.canActivate(createContext(request, reply))).resolves.toBe(true);
    expect(reply.headers).toEqual({
      'X-RateLimit-Limit': '2',
      'X-RateLimit-Remaining': '1',
      'X-RateLimit-Reset': '30',
    });
  });

  it('throws 429 with Retry-After once the limit is exceeded', async () => {
    const env = makeTestEnv({ RATE_LIMIT_MAX: '1', RATE_LIMIT_WINDOW_SEC: '30' });
    const { guard } = setup(env);
    const reply = createReply();
    const request = { url: '/api/v1/users?page=1', ip: '10.0.0.2', headers: {} };

    await guard.canActivate(createContext(request, reply));
    const error = await guard
      .canActivate(createContext(request, reply))
      .catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 429, code: ERROR_CODES.RATE_LIMITED });
    const headers = (error as AppError).headers ?? {};
    expect(Number(headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect(reply.headers['X-RateLimit-Remaining']).toBe('0');
  });

  it('applies the stricter auth window to auth routes', async () => {
    const env = makeTestEnv({
      RATE_LIMIT_AUTH_MAX: '1',
      RATE_LIMIT_AUTH_WINDOW_SEC: '45',
      RATE_LIMIT_MAX: '100',
    });
    const { guard, redis } = setup(env);
    const request = { url: '/api/v1/auth/login', ip: '10.0.0.3', headers: {} };

    await guard.canActivate(createContext(request, createReply()));
    const error = await guard
      .canActivate(createContext(request, createReply()))
      .catch((error_: unknown) => error_);

    expect(error).toMatchObject({ status: 429 });
    expect(redis.keys()).toEqual(['base-be-test:rl:auth:10.0.0.3']);
  });

  it('keys authenticated requests by user id instead of ip', async () => {
    const { guard, redis } = setup();
    const request = {
      url: '/api/v1/users',
      ip: '10.0.0.4',
      headers: {},
      user: { id: 'user-7', email: 'u@example.com', roles: ['user'] },
    };

    await guard.canActivate(createContext(request, createReply()));

    expect(redis.keys()).toEqual(['base-be-test:rl:default:user-7']);
  });

  it('skips rate limiting when the handler is marked with SkipRateLimit', async () => {
    const { guard, redis } = setup();
    const handler = function skippedHandler() {};
    Reflect.defineMetadata('skipRateLimit', true, handler);
    const context = {
      getHandler: () => handler,
      getClass: () => class Controller {},
      switchToHttp: () => ({
        getRequest: () => ({ url: '/api/v1/health', ip: '10.0.0.5', headers: {} }),
        getResponse: () => createReply(),
      }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(redis.keys()).toEqual([]);
  });
});
