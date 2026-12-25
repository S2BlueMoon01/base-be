import { Inject, Injectable } from '@nestjs/common';

import { errorMessage } from '@/common/helpers/error.helper';
import { isErr, safeJsonParse } from '@/common/helpers/result.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { APP_ENV, type AppEnv } from '@/config/env';

import { REDIS_CLIENT, type RedisClient } from '../redis/redis.client';

const SCAN_COUNT = 100;
const GLOB_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;

@Injectable()
export class CacheService {
  private readonly prefix: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.prefix = env.CACHE_PREFIX;
  }

  key(...parts: string[]): string {
    return [this.prefix, ...parts].join(':');
  }

  async get<T>(key: string): Promise<T | undefined> {
    try {
      const raw = await this.redis.get(key);
      if (raw === null) {
        this.logger.debug({ key }, 'cache miss');
        return undefined;
      }
      const parsed = safeJsonParse<T>(raw);
      if (isErr(parsed)) {
        this.logger.warn({ key }, 'cache entry is not valid JSON');
        return undefined;
      }
      this.logger.debug({ key }, 'cache hit');
      return parsed.value;
    } catch (error) {
      this.logger.warn({ key, err: errorMessage(error) }, 'cache get failed');
      return undefined;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), 'PX', ttlSeconds * 1000);
    } catch (error) {
      this.logger.warn({ key, err: errorMessage(error) }, 'cache set failed');
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    try {
      await this.redis.del(...keys);
    } catch (error) {
      this.logger.warn({ err: errorMessage(error) }, 'cache delete failed');
    }
  }

  async getOrSet<T>(key: string, ttlSeconds: number, factory: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== undefined) {
      return cached;
    }
    const value = await factory();
    await this.set(key, value, ttlSeconds);
    return value;
  }

  async delByPrefix(prefix: string): Promise<number> {
    const pattern = `${prefix.replaceAll(GLOB_SPECIAL_CHARACTERS, String.raw`\$&`)}*`;
    let cursor = '0';
    let deleted = 0;
    try {
      do {
        const [nextCursor, keys] = await this.redis.scan(
          cursor,
          'MATCH',
          pattern,
          'COUNT',
          SCAN_COUNT,
        );
        if (keys.length > 0) {
          deleted += await this.redis.del(...keys);
        }
        cursor = nextCursor;
      } while (cursor !== '0');
    } catch (error) {
      this.logger.warn({ prefix, err: errorMessage(error) }, 'cache prefix delete failed');
    }
    return deleted;
  }
}
