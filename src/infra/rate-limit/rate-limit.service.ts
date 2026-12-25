import { Inject, Injectable } from '@nestjs/common';

import { errorMessage } from '@/common/helpers/error.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { APP_ENV, type AppEnv } from '@/config/env';

import { REDIS_CLIENT, type RedisClient } from '../redis/redis.client';
import { RATE_LIMIT_SCRIPT } from '../redis/scripts';

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  remaining: number;
  retryAfterMs: number;
}

function parseScriptResult(raw: unknown): [count: number, ttlMs: number] {
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error('Unexpected rate limit script response');
  }
  const count = Number(raw[0]);
  const ttlMs = Number(raw[1]);
  if (Number.isNaN(count) || Number.isNaN(ttlMs)) {
    throw new TypeError('Unexpected rate limit script response');
  }
  return [count, ttlMs];
}

@Injectable()
export class RateLimitService {
  private readonly prefix: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.prefix = `${env.CACHE_PREFIX}:rl`;
  }

  key(bucket: string, identifier: string): string {
    return `${this.prefix}:${bucket}:${identifier}`;
  }

  async consume(key: string, rule: RateLimitRule): Promise<RateLimitResult> {
    try {
      const [count, pttl] = parseScriptResult(
        await this.redis.eval(RATE_LIMIT_SCRIPT, 1, key, rule.windowMs),
      );
      return {
        allowed: count <= rule.limit,
        count,
        remaining: Math.max(0, rule.limit - count),
        retryAfterMs: pttl > 0 ? pttl : rule.windowMs,
      };
    } catch (error) {
      this.logger.warn(
        { key, err: errorMessage(error) },
        'rate limit check failed; allowing request',
      );
      return { allowed: true, count: 0, remaining: rule.limit, retryAfterMs: 0 };
    }
  }
}
