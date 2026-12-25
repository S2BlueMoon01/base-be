import { beforeEach, describe, expect, it } from 'vitest';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { sha256Hex } from '@/common/helpers/crypto.helper';
import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { IdempotencyService } from './idempotency.service';

function setup(redis = new FakeRedis()) {
  const logger = createMockLogger();
  const service = new IdempotencyService(
    redis,
    logger,
    makeTestEnv({ CACHE_PREFIX: 'test-idem', IDEMPOTENCY_TTL_SEC: '3600' }),
  );
  return { redis, logger, service };
}

const INPUT = { scope: 'POST /api/v1/users:actor-1', key: 'key-1', body: { email: 'a@b.c' } };

describe('IdempotencyService', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    redis = new FakeRedis();
  });

  it('acquires an in-progress lock on first use', async () => {
    const { service } = setup(redis);

    const result = await service.begin(INPUT);

    expect(result.kind).toBe('acquired');
    expect(redis.keys()).toHaveLength(1);
    const stored = JSON.parse(redis.keys().map((key) => redis.peek(key))[0] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(stored).toMatchObject({ state: 'in_progress' });
  });

  it('replays the stored response after completion', async () => {
    const { service } = setup(redis);
    const started = await service.begin(INPUT);
    if (started.kind !== 'acquired') {
      throw new Error('expected acquired');
    }

    await service.complete(started.record, { data: { id: 'user-1' } });
    const replayed = await service.begin(INPUT);

    expect(replayed).toEqual({ kind: 'replay', body: { data: { id: 'user-1' } } });
  });

  it('rejects reuse of a key with a different payload after completion', async () => {
    const { service } = setup(redis);
    const started = await service.begin(INPUT);
    if (started.kind !== 'acquired') {
      throw new Error('expected acquired');
    }
    await service.complete(started.record, { data: 'ok' });

    const error = await service
      .begin({ ...INPUT, body: { email: 'other@b.c' } })
      .catch((error_: unknown) => error_);

    expect(error).toMatchObject({ status: 409, code: ERROR_CODES.IDEMPOTENCY_KEY_REUSED });
  });

  it('rejects a concurrent request with the same key and payload as in progress', async () => {
    const { service } = setup(redis);
    await service.begin(INPUT);

    const error = await service.begin(INPUT).catch((error_: unknown) => error_);

    expect(error).toMatchObject({ status: 409, code: ERROR_CODES.IDEMPOTENCY_IN_PROGRESS });
  });

  it('rejects a concurrent request with the same key and a different payload as reused', async () => {
    const { service } = setup(redis);
    await service.begin(INPUT);

    const error = await service
      .begin({ ...INPUT, body: { email: 'other@b.c' } })
      .catch((error_: unknown) => error_);

    expect(error).toMatchObject({ status: 409, code: ERROR_CODES.IDEMPOTENCY_KEY_REUSED });
  });

  it('scopes keys by actor and route', async () => {
    const { service } = setup(redis);
    const first = await service.begin(INPUT);
    const otherActor = await service.begin({ ...INPUT, scope: 'POST /api/v1/users:actor-2' });

    expect(first.kind).toBe('acquired');
    expect(otherActor.kind).toBe('acquired');
  });

  it('lets the client retry after abort', async () => {
    const { service } = setup(redis);
    const started = await service.begin(INPUT);
    if (started.kind !== 'acquired') {
      throw new Error('expected acquired');
    }

    await service.abort(started.record);

    expect(redis.keys()).toEqual([]);
    const retried = await service.begin(INPUT);
    expect(retried.kind).toBe('acquired');
  });

  it('does not release a lock owned by another request', async () => {
    const { service } = setup(redis);
    const first = await service.begin(INPUT);
    if (first.kind !== 'acquired') {
      throw new Error('expected acquired');
    }

    await service.abort({ ...first.record, lockValue: '{"state":"in_progress","token":"x"}' });

    expect(redis.keys()).toHaveLength(1);
  });

  it('discards malformed records and processes without replay protection', async () => {
    const { service, logger } = setup(redis);
    const key = `test-idem:idem:${sha256Hex(`${INPUT.scope}:${INPUT.key}`)}`;
    await redis.set(key, 'not-json', 'PX', 10_000);

    const result = await service.begin(INPUT);

    expect(result.kind).toBe('acquired');
    expect(logger.warn).toHaveBeenCalledWith({ key }, 'discarding malformed idempotency record');
  });

  it('discards records that are valid JSON but not a known idempotency shape', async () => {
    const { service } = setup(redis);
    const key = `test-idem:idem:${sha256Hex(`${INPUT.scope}:${INPUT.key}`)}`;
    await redis.set(key, '{"state":"weird"}', 'PX', 10_000);

    const result = await service.begin(INPUT);

    expect(result.kind).toBe('acquired');
  });

  it('passes through and logs when Redis is unavailable', async () => {
    const { service, logger } = setup(redis);
    redis.setUnavailable(true);

    await expect(service.begin(INPUT)).resolves.toEqual({ kind: 'pass' });
    await expect(
      service.complete({ redisKey: 'k', lockValue: 'v', requestHash: 'h' }, {}),
    ).resolves.toBeUndefined();
    await expect(
      service.abort({ redisKey: 'k', lockValue: 'v', requestHash: 'h' }),
    ).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });

  it('warns when completion finds the lock was lost', async () => {
    const { service, logger } = setup(redis);

    await service.complete({ redisKey: 'missing', lockValue: 'v', requestHash: 'h' }, {});

    expect(logger.warn).toHaveBeenCalledWith(
      { key: 'missing' },
      'idempotency completion skipped because the lock was lost',
    );
  });

  it('uses the configured completed TTL', async () => {
    const { service } = setup(redis);
    const started = await service.begin(INPUT);
    if (started.kind !== 'acquired') {
      throw new Error('expected acquired');
    }

    await service.complete(started.record, { ok: true });

    const ttl = await redis.pttl(started.record.redisKey);
    expect(ttl).toBeGreaterThan(3_500_000);
    expect(ttl).toBeLessThanOrEqual(3_600_000);
  });

  it('exposes AppError instances for conflict failures', async () => {
    const { service } = setup(redis);
    await service.begin(INPUT);

    const error = await service.begin(INPUT).catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(AppError);
  });
});
