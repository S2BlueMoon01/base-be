import { describe, expect, it, vi } from 'vitest';

import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { CacheService } from './cache.service';

function setup() {
  const redis = new FakeRedis();
  const logger = createMockLogger();
  const cache = new CacheService(redis, logger, makeTestEnv({ CACHE_PREFIX: 'test-cache' }));
  return { redis, logger, cache };
}

describe('CacheService', () => {
  it('builds namespaced keys from the configured prefix', () => {
    const { cache } = setup();
    expect(cache.key('perm', 'user', '123')).toBe('test-cache:perm:user:123');
  });

  it('returns undefined and logs a miss for unknown keys', async () => {
    const { cache, logger } = setup();

    await expect(cache.get('missing')).resolves.toBeUndefined();
    expect(logger.debug).toHaveBeenCalledWith({ key: 'missing' }, 'cache miss');
  });

  it('round-trips JSON values, sets a PX ttl and logs hits', async () => {
    const { cache, redis, logger } = setup();
    await cache.set('user:1', { id: 1, roles: ['admin'] }, 30);

    expect(await redis.pttl('user:1')).toBeGreaterThan(0);
    expect(await redis.pttl('user:1')).toBeLessThanOrEqual(30_000);
    await expect(cache.get('user:1')).resolves.toEqual({ id: 1, roles: ['admin'] });
    expect(logger.debug).toHaveBeenCalledWith({ key: 'user:1' }, 'cache hit');
  });

  it('serves subsequent reads from cache inside getOrSet', async () => {
    const { cache } = setup();
    const factory = vi.fn(() => Promise.resolve({ total: 42 }));

    const first = await cache.getOrSet('counters', 60, factory);
    const second = await cache.getOrSet('counters', 60, factory);

    expect(first).toEqual({ total: 42 });
    expect(second).toEqual({ total: 42 });
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('deletes explicit keys and ignores empty delete calls', async () => {
    const { cache, redis } = setup();
    await cache.set('a', 1, 30);
    await cache.set('b', 2, 30);

    await cache.del('a');
    await cache.del();
    await cache.del('missing');

    expect(redis.keys()).toEqual(['b']);
  });

  it('deletes keys by prefix using SCAN', async () => {
    const { cache, redis } = setup();
    await cache.set('roles:1', { id: 1 }, 30);
    await cache.set('roles:2', { id: 2 }, 30);
    await cache.set('users:1', { id: 1 }, 30);

    await expect(cache.delByPrefix('roles:')).resolves.toBe(2);
    expect(redis.keys()).toEqual(['users:1']);
  });

  it('escapes glob characters when deleting by prefix', async () => {
    const { cache, redis } = setup();
    await cache.set('a.b:1', 1, 30);
    await cache.set('axb:1', 2, 30);

    await expect(cache.delByPrefix('a.b:')).resolves.toBe(1);
    expect(redis.keys()).toEqual(['axb:1']);
  });

  it('treats corrupt cache entries as misses', async () => {
    const { cache, redis, logger } = setup();
    await redis.set('broken', '{not-json', 'PX', 10_000);

    await expect(cache.get('broken')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith({ key: 'broken' }, 'cache entry is not valid JSON');
  });

  it('degrades to a miss and logs when Redis is unavailable', async () => {
    const { cache, redis, logger } = setup();
    redis.setUnavailable(true);

    await expect(cache.get('k')).resolves.toBeUndefined();
    await expect(cache.set('k', 1, 10)).resolves.toBeUndefined();
    await expect(cache.del('k')).resolves.toBeUndefined();
    await expect(cache.delByPrefix('k')).resolves.toBe(0);
    await expect(cache.getOrSet('k', 10, () => Promise.resolve('fresh'))).resolves.toBe('fresh');
    expect(logger.warn).toHaveBeenCalledTimes(6);
  });
});
