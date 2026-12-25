import { setTimeout as delay } from 'node:timers/promises';

import { Inject, Injectable } from '@nestjs/common';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { randomToken } from '@/common/helpers/crypto.helper';
import { errorMessage } from '@/common/helpers/error.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { APP_ENV, type AppEnv } from '@/config/env';

import { REDIS_CLIENT, type RedisClient } from '../redis/redis.client';
import { LOCK_EXTEND_SCRIPT, LOCK_RELEASE_SCRIPT } from '../redis/scripts';

const DEFAULT_RETRY_DELAY_MS = 50;

export interface LockHandle {
  key: string;
  value: string;
  ttlMs: number;
}

export interface AcquireLockOptions {
  retries?: number;
  retryDelayMs?: number;
}

@Injectable()
export class LockService {
  private readonly prefix: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.prefix = `${env.CACHE_PREFIX}:lock`;
  }

  key(name: string): string {
    return `${this.prefix}:${name}`;
  }

  async acquire(
    name: string,
    ttlMs: number,
    options: AcquireLockOptions = {},
  ): Promise<LockHandle | null> {
    const key = this.key(name);
    const value = randomToken(16);
    const retries = options.retries ?? 0;
    const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const result = await this.redis.set(key, value, 'PX', ttlMs, 'NX');
        if (result === 'OK') {
          return { key, value, ttlMs };
        }
      } catch (error) {
        this.logger.warn({ key, err: errorMessage(error) }, 'lock acquire failed');
        return null;
      }
      if (attempt < retries) {
        await delay(retryDelayMs);
      }
    }
    return null;
  }

  async extend(handle: LockHandle, ttlMs: number): Promise<boolean> {
    try {
      const result = await this.redis.eval(LOCK_EXTEND_SCRIPT, 1, handle.key, handle.value, ttlMs);
      return result === 1;
    } catch (error) {
      this.logger.warn({ key: handle.key, err: errorMessage(error) }, 'lock extend failed');
      return false;
    }
  }

  async release(handle: LockHandle): Promise<boolean> {
    try {
      const result = await this.redis.eval(LOCK_RELEASE_SCRIPT, 1, handle.key, handle.value);
      return result === 1;
    } catch (error) {
      this.logger.warn({ key: handle.key, err: errorMessage(error) }, 'lock release failed');
      return false;
    }
  }

  async withLock<T>(
    name: string,
    ttlMs: number,
    callback: () => Promise<T>,
    options: AcquireLockOptions = {},
  ): Promise<T> {
    const handle = await this.acquire(name, ttlMs, options);
    if (handle === null) {
      throw AppError.conflict(ERROR_CODES.LOCK_NOT_ACQUIRED, 'Could not acquire lock');
    }
    try {
      return await callback();
    } finally {
      await this.release(handle);
    }
  }
}
