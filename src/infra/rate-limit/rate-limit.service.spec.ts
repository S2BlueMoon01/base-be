import { describe, expect, it } from 'vitest';

import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { RATE_LIMIT_SCRIPT } from '../redis/scripts';
import { RateLimitService } from './rate-limit.service';

function setup(redis = new FakeRedis()) {
  const logger = createMockLogger();
  const service = new RateLimitService(redis, logger, makeTestEnv({ CACHE_PREFIX: 'test-rl' }));
  return { redis, logger, service };
}

describe('RateLimitService', () => {
  it('namespaces bucket keys', () => {
    const { service } = setup();
    expect(service.key('auth', '127.0.0.1')).toBe('test-rl:rl:auth:127.0.0.1');
  });

  it('allows requests up to the limit and rejects the next one', async () => {
    const { service, redis } = setup();
    const rule = { limit: 2, windowMs: 60_000 };

    const first = await service.consume('k', rule);
    const second = await service.consume('k', rule);
    const third = await service.consume('k', rule);

    expect(first).toMatchObject({ allowed: true, count: 1, remaining: 1 });
    expect(second).toMatchObject({ allowed: true, count: 2, remaining: 0 });
    expect(third).toMatchObject({ allowed: false, count: 3, remaining: 0 });
    expect(third.retryAfterMs).toBeGreaterThan(0);
    expect(await redis.pttl('k')).toBeGreaterThan(0);
  });

  it('keeps the original window expiry while counting', async () => {
    const { service, redis } = setup();
    await service.consume('k', { limit: 5, windowMs: 60_000 });
    await redis.pexpire('k', 5000);

    const result = await service.consume('k', { limit: 5, windowMs: 60_000 });

    expect(result.retryAfterMs).toBeLessThanOrEqual(5000);
    expect(await redis.pttl('k')).toBeLessThanOrEqual(5000);
  });

  it('fails open and logs when Redis is unavailable', async () => {
    const redis = new FakeRedis({ unavailable: true });
    const { service, logger } = setup(redis);

    const result = await service.consume('k', { limit: 1, windowMs: 1000 });

    expect(result).toEqual({ allowed: true, count: 0, remaining: 1, retryAfterMs: 0 });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('fails open when the script returns an unexpected payload', async () => {
    const redis = new FakeRedis();
    redis.eval = () => Promise.resolve('garbage');
    const { service, logger } = setup(redis);

    const result = await service.consume('k', { limit: 1, windowMs: 1000 });

    expect(result.allowed).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      { key: 'k', err: 'Unexpected rate limit script response' },
      'rate limit check failed; allowing request',
    );
  });

  it('uses the rate limit script marker understood by the fake redis', () => {
    expect(RATE_LIMIT_SCRIPT).toContain('rate-limit:consume');
  });
});
