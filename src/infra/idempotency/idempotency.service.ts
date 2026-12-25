import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { AppError, isAppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { fingerprint, randomToken, sha256Hex } from '@/common/helpers/crypto.helper';
import { errorMessage } from '@/common/helpers/error.helper';
import { isErr, safeJsonParse } from '@/common/helpers/result.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { APP_ENV, type AppEnv } from '@/config/env';

import { REDIS_CLIENT, type RedisClient } from '../redis/redis.client';
import { IDEMPOTENCY_ABORT_SCRIPT, IDEMPOTENCY_COMPLETE_SCRIPT } from '../redis/scripts';

const MAX_ACQUIRE_ATTEMPTS = 3;

const inProgressSchema = z.object({
  state: z.literal('in_progress'),
  requestHash: z.string(),
  token: z.string(),
});

const completedSchema = z.object({
  state: z.literal('completed'),
  requestHash: z.string(),
  body: z.unknown(),
});

export interface IdempotencyRecord {
  redisKey: string;
  lockValue: string;
  requestHash: string;
}

export type IdempotencyBeginResult =
  | { kind: 'acquired'; record: IdempotencyRecord }
  | { kind: 'replay'; body: unknown }
  | { kind: 'pass' };

export interface BeginIdempotencyInput {
  scope: string;
  key: string;
  body: unknown;
}

@Injectable()
export class IdempotencyService {
  private readonly prefix: string;
  private readonly lockTtlMs: number;
  private readonly completedTtlMs: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.prefix = `${env.CACHE_PREFIX}:idem`;
    this.lockTtlMs = env.IDEMPOTENCY_LOCK_TTL_SEC * 1000;
    this.completedTtlMs = env.IDEMPOTENCY_TTL_SEC * 1000;
  }

  async begin(input: BeginIdempotencyInput): Promise<IdempotencyBeginResult> {
    const redisKey = `${this.prefix}:${sha256Hex(`${input.scope}:${input.key}`)}`;
    const requestHash = fingerprint(input.body ?? null);
    const lockValue = JSON.stringify({ state: 'in_progress', requestHash, token: randomToken(16) });
    try {
      for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt += 1) {
        const stored = await this.redis.set(redisKey, lockValue, 'PX', this.lockTtlMs, 'NX');
        if (stored === 'OK') {
          return { kind: 'acquired', record: { redisKey, lockValue, requestHash } };
        }
        const existing = await this.redis.get(redisKey);
        if (existing === null) {
          continue;
        }
        const resolved = await this.resolveExisting(redisKey, existing, requestHash);
        if (resolved !== null) {
          return resolved;
        }
      }
      this.logger.warn({ key: redisKey }, 'idempotency key kept expiring while acquiring');
      return { kind: 'pass' };
    } catch (error) {
      if (isAppError(error)) {
        throw error;
      }
      this.logger.warn(
        { err: errorMessage(error) },
        'idempotency store unavailable; processing without replay protection',
      );
      return { kind: 'pass' };
    }
  }

  async complete(record: IdempotencyRecord, body: unknown): Promise<void> {
    const completedValue = JSON.stringify({
      state: 'completed',
      requestHash: record.requestHash,
      body,
    });
    try {
      const result = await this.redis.eval(
        IDEMPOTENCY_COMPLETE_SCRIPT,
        1,
        record.redisKey,
        record.lockValue,
        completedValue,
        this.completedTtlMs,
      );
      if (result !== 1) {
        this.logger.warn(
          { key: record.redisKey },
          'idempotency completion skipped because the lock was lost',
        );
      }
    } catch (error) {
      this.logger.warn(
        { key: record.redisKey, err: errorMessage(error) },
        'idempotency completion failed',
      );
    }
  }

  async abort(record: IdempotencyRecord): Promise<void> {
    try {
      await this.redis.eval(IDEMPOTENCY_ABORT_SCRIPT, 1, record.redisKey, record.lockValue);
    } catch (error) {
      this.logger.warn(
        { key: record.redisKey, err: errorMessage(error) },
        'idempotency abort failed',
      );
    }
  }

  /** Returns null when a malformed record was discarded so the caller can retry acquiring. */
  private async resolveExisting(
    redisKey: string,
    raw: string,
    requestHash: string,
  ): Promise<IdempotencyBeginResult | null> {
    const json = safeJsonParse(raw);
    const completed = isErr(json) ? undefined : completedSchema.safeParse(json.value);
    if (completed?.success === true) {
      assertSamePayload(completed.data.requestHash, requestHash);
      return { kind: 'replay', body: completed.data.body };
    }
    const inProgress = isErr(json) ? undefined : inProgressSchema.safeParse(json.value);
    if (inProgress?.success === true) {
      assertSamePayload(inProgress.data.requestHash, requestHash);
      throw AppError.conflict(
        ERROR_CODES.IDEMPOTENCY_IN_PROGRESS,
        'A request with this idempotency key is already in progress',
      );
    }
    this.logger.warn({ key: redisKey }, 'discarding malformed idempotency record');
    await this.redis.del(redisKey);
    return null;
  }
}

function assertSamePayload(storedHash: string, requestHash: string): void {
  if (storedHash !== requestHash) {
    throw AppError.conflict(
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      'Idempotency key was already used with a different request payload',
    );
  }
}
