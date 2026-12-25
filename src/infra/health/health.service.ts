import { Inject, Injectable } from '@nestjs/common';

import { APP_VERSION } from '@/common/constants';
import { nowUtc, toIsoUtc } from '@/common/helpers/date.helper';
import { errorMessage } from '@/common/helpers/error.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { REDIS_CLIENT, type RedisClient } from '@/infra/redis/redis.client';

export type DependencyStatus = 'up' | 'down';

export interface LivenessResult {
  status: 'ok';
  version: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ReadinessResult {
  status: 'ok' | 'error';
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
  };
}

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
  ) {}

  liveness(): LivenessResult {
    return {
      status: 'ok',
      version: APP_VERSION,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: toIsoUtc(nowUtc()),
    };
  }

  async readiness(): Promise<ReadinessResult> {
    const [database, redis] = await Promise.all([this.checkDatabase(), this.checkRedis()]);
    return {
      status: database === 'up' && redis === 'up' ? 'ok' : 'error',
      checks: { database, redis },
    };
  }

  private async checkDatabase(): Promise<DependencyStatus> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return 'up';
    } catch (error) {
      this.logger.warn({ err: errorMessage(error) }, 'health check: database is down');
      return 'down';
    }
  }

  private async checkRedis(): Promise<DependencyStatus> {
    try {
      const pong = await this.redis.ping();
      return pong === 'PONG' ? 'up' : 'down';
    } catch (error) {
      this.logger.warn({ err: errorMessage(error) }, 'health check: redis is down');
      return 'down';
    }
  }
}
