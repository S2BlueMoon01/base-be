import { describe, expect, it, vi } from 'vitest';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { LockService } from './lock.service';

function setup() {
  const redis = new FakeRedis();
  const logger = createMockLogger();
  const locks = new LockService(redis, logger, makeTestEnv({ CACHE_PREFIX: 'test-lock' }));
  return { redis, logger, locks };
}

describe('LockService', () => {
  it('acquires a lock with a unique token and an expiry', async () => {
    const { locks, redis } = setup();

    const handle = await locks.acquire('job:1', 5000);

    expect(handle).not.toBeNull();
    expect(handle?.key).toBe('test-lock:lock:job:1');
    expect(redis.peek('test-lock:lock:job:1')).toBe(handle?.value);
    expect(await redis.pttl('test-lock:lock:job:1')).toBeGreaterThan(0);
  });

  it('returns null when the lock is already held', async () => {
    const { locks } = setup();
    await locks.acquire('job:1', 5000);

    await expect(locks.acquire('job:1', 5000)).resolves.toBeNull();
  });

  it('retries until the lock becomes available', async () => {
    const { locks } = setup();
    const first = await locks.acquire('job:1', 5000);
    expect(first).not.toBeNull();

    const pending = locks.acquire('job:1', 5000, { retries: 5, retryDelayMs: 1 });
    await locks.release(first!);

    await expect(pending).resolves.toMatchObject({ key: 'test-lock:lock:job:1' });
  });

  it('gives up after exhausting retries', async () => {
    const { locks } = setup();
    await locks.acquire('job:1', 5000);

    await expect(locks.acquire('job:1', 5000, { retries: 1, retryDelayMs: 1 })).resolves.toBeNull();
  });

  it('only releases a lock with the matching token', async () => {
    const { locks, redis } = setup();
    const handle = await locks.acquire('job:1', 5000);

    const forged = { ...handle!, value: 'forged-token' };
    await expect(locks.release(forged)).resolves.toBe(false);
    expect(redis.peek('test-lock:lock:job:1')).toBe(handle?.value);

    await expect(locks.release(handle!)).resolves.toBe(true);
    expect(redis.peek('test-lock:lock:job:1')).toBeUndefined();
  });

  it('extends a held lock and refuses to extend with a foreign token', async () => {
    const { locks, redis } = setup();
    const handle = await locks.acquire('job:1', 100);

    await expect(locks.extend(handle!, 10_000)).resolves.toBe(true);
    expect(await redis.pttl('test-lock:lock:job:1')).toBeGreaterThan(1000);
    await expect(locks.extend({ ...handle!, value: 'other' }, 10_000)).resolves.toBe(false);
  });

  it('runs the callback under withLock and releases afterwards', async () => {
    const { locks, redis } = setup();
    const callback = vi.fn(() => Promise.resolve('done'));

    await expect(locks.withLock('job:2', 5000, callback)).resolves.toBe('done');
    expect(callback).toHaveBeenCalledTimes(1);
    expect(redis.keys()).toEqual([]);
  });

  it('releases the lock even when the callback throws', async () => {
    const { locks, redis } = setup();

    await expect(
      locks.withLock('job:3', 5000, () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect(redis.keys()).toEqual([]);
  });

  it('throws LOCK_NOT_ACQUIRED when withLock cannot acquire', async () => {
    const { locks } = setup();
    await locks.acquire('job:4', 5000);

    const error = await locks
      .withLock('job:4', 5000, () => Promise.resolve('never'))
      .catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 409, code: ERROR_CODES.LOCK_NOT_ACQUIRED });
  });

  it('fails closed and logs when Redis errors during lock operations', async () => {
    const { locks, redis, logger } = setup();
    const handle = await locks.acquire('job:5', 5000);
    redis.setUnavailable(true);

    await expect(locks.acquire('job:6', 5000)).resolves.toBeNull();
    await expect(locks.extend(handle!, 5000)).resolves.toBe(false);
    await expect(locks.release(handle!)).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });
});
