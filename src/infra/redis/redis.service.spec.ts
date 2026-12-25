import { describe, expect, it, vi } from 'vitest';

import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { RedisService } from './redis.service';

const mocks = vi.hoisted(() => {
  interface FakeClient {
    options: Record<string, unknown>;
    handlers: Map<string, (...args: unknown[]) => void>;
    on: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    quit: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }
  const state: { last?: FakeClient } = {};
  const Redis = vi.fn(function createFakeRedis(_url: string, options: Record<string, unknown>) {
    const client: FakeClient = {
      options,
      handlers: new Map(),
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        client.handlers.set(event, handler);
        return client;
      }),
      connect: vi.fn(() => Promise.resolve()),
      quit: vi.fn(() => Promise.resolve('OK')),
      disconnect: vi.fn(),
    };
    state.last = client;
    return client;
  });
  return { Redis, state };
});

vi.mock('ioredis', () => ({ Redis: mocks.Redis }));

describe('RedisService', () => {
  it('creates a lazy, fail-open redis client and connects on init', async () => {
    const logger = createMockLogger();
    const service = new RedisService(
      makeTestEnv({ REDIS_URL: 'redis://:pw@redis:6379/1' }),
      logger,
    );
    const client = mocks.state.last;
    expect(client).toBeDefined();
    expect(mocks.Redis).toHaveBeenCalledWith('redis://:pw@redis:6379/1', {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 2,
      connectTimeout: 5000,
      retryStrategy: expect.any(Function) as unknown,
    });
    expect(service.connection).toBe(client);

    await service.onModuleInit();
    expect(client?.connect).toHaveBeenCalledTimes(1);
  });

  it('logs and continues when Redis is down at startup', async () => {
    const logger = createMockLogger();
    const service = new RedisService(makeTestEnv(), logger);
    const client = mocks.state.last;
    client?.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { err: 'ECONNREFUSED' },
      'Redis is unavailable at startup; continuing in degraded mode',
    );

    const retryStrategy = client?.options.retryStrategy as (attempt: number) => number;
    expect(retryStrategy(1)).toBe(200);
    expect(retryStrategy(100)).toBe(2000);

    const onError = client?.handlers.get('error');
    onError?.(new Error('socket closed'));
    expect(logger.warn).toHaveBeenCalledWith({ err: 'socket closed' }, 'Redis connection error');
  });

  it('quits on destroy and falls back to disconnect when quit fails', async () => {
    const logger = createMockLogger();
    const service = new RedisService(makeTestEnv(), logger);

    await service.onModuleDestroy();
    expect(mocks.state.last?.quit).toHaveBeenCalledTimes(1);

    mocks.state.last?.quit.mockRejectedValueOnce(new Error('not connected'));
    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
    expect(mocks.state.last?.disconnect).toHaveBeenCalledTimes(1);
  });
});
