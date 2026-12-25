import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import { CacheService } from '@/infra/cache/cache.service';
import { IdempotencyService } from '@/infra/idempotency/idempotency.service';
import { LockService } from '@/infra/lock/lock.service';
import { RateLimitService } from '@/infra/rate-limit/rate-limit.service';

import { createIntegrationContext, type IntegrationContext } from '@test/helpers/app';

let ctx: IntegrationContext;
let cache: CacheService;
let lock: LockService;
let rateLimit: RateLimitService;
let idempotency: IdempotencyService;

beforeAll(async () => {
  ctx = await createIntegrationContext();
  cache = ctx.app.get(CacheService);
  lock = ctx.app.get(LockService);
  rateLimit = ctx.app.get(RateLimitService);
  idempotency = ctx.app.get(IdempotencyService);
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await ctx.redis.flushall();
});

describe('Redis backed infrastructure integration', () => {
  it('stores, reads and deletes prefixed cache entries', async () => {
    await cache.set('base-be-test:item:1', { name: 'one' }, 30);
    expect(await cache.get<{ name: string }>('base-be-test:item:1')).toEqual({ name: 'one' });
    expect(await cache.get('base-be-test:item:missing')).toBeUndefined();

    await cache.set('base-be-test:item:2', { name: 'two' }, 30);
    await cache.set('base-be-test:other:1', { name: 'other' }, 30);
    expect(await cache.delByPrefix('base-be-test:item')).toBe(2);
    expect(await cache.get('base-be-test:item:1')).toBeUndefined();
    expect(await cache.get('base-be-test:other:1')).toEqual({ name: 'other' });

    await cache.del('base-be-test:other:1');
    expect(await cache.get('base-be-test:other:1')).toBeUndefined();
  });

  it('guards critical sections with token-owned Lua locks', async () => {
    const handle = await lock.acquire('job-1', 5000);
    expect(handle).not.toBeNull();
    if (handle === null) {
      throw new Error('Expected lock handle');
    }
    expect(await lock.acquire('job-1', 5000)).toBeNull();
    expect(await lock.extend(handle, 10_000)).toBe(true);
    expect(await lock.release(handle)).toBe(true);
    expect(await lock.release(handle)).toBe(false);

    const value = await lock.withLock('job-1', 5000, async () => 'done');
    expect(value).toBe('done');
    const reacquired = await lock.acquire('job-1', 5000, { retries: 1, retryDelayMs: 10 });
    expect(reacquired).not.toBeNull();
  });

  it('consumes rate limit windows atomically and rejects once exceeded', async () => {
    const key = rateLimit.key('default', 'user-1');
    const rule = { limit: 2, windowMs: 60_000 };

    const first = await rateLimit.consume(key, rule);
    expect(first).toMatchObject({ allowed: true, count: 1, remaining: 1 });
    const second = await rateLimit.consume(key, rule);
    expect(second).toMatchObject({ allowed: true, count: 2, remaining: 0 });
    const third = await rateLimit.consume(key, rule);
    expect(third.allowed).toBe(false);
    expect(third.count).toBe(3);
    expect(third.retryAfterMs).toBeGreaterThan(0);

    const other = await rateLimit.consume(rateLimit.key('default', 'user-2'), rule);
    expect(other.allowed).toBe(true);
  });

  it('replays completed idempotent requests and blocks mismatched payloads', async () => {
    const scope = 'POST /api/v1/users:actor-1';
    const payload = { email: 'a@b.co' };

    const first = await idempotency.begin({ scope, key: 'key-1', body: payload });
    expect(first.kind).toBe('acquired');
    if (first.kind !== 'acquired') {
      throw new Error('Expected acquired idempotency record');
    }

    await expect(idempotency.begin({ scope, key: 'key-1', body: payload })).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.IDEMPOTENCY_IN_PROGRESS,
    });

    const storedBody = { data: { id: 'user-1' } };
    await idempotency.complete(first.record, storedBody);
    const replay = await idempotency.begin({ scope, key: 'key-1', body: payload });
    expect(replay).toEqual({ kind: 'replay', body: storedBody });

    await expect(
      idempotency.begin({ scope, key: 'key-1', body: { email: 'other@b.co' } }),
    ).rejects.toMatchObject({ status: 409, code: ERROR_CODES.IDEMPOTENCY_KEY_REUSED });

    const second = await idempotency.begin({ scope, key: 'key-2', body: payload });
    expect(second.kind).toBe('acquired');
    if (second.kind === 'acquired') {
      await idempotency.abort(second.record);
    }
    const retried = await idempotency.begin({ scope, key: 'key-2', body: payload });
    expect(retried.kind).toBe('acquired');
  });
});
