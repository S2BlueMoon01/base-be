import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';

import { AppModule } from '@/app.module';
import { createApp } from '@/bootstrap';
import type { AppEnv, EnvSource } from '@/config/env';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { startTestInfrastructure, type TestInfrastructure } from './infra';
import { applyEnvToProcess, makeTestEnv } from './test-env';

import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

export interface IntegrationContext {
  infra: TestInfrastructure;
  env: AppEnv;
  app: INestApplicationContext;
  prisma: PrismaService;
  redis: Redis;
  close: () => Promise<void>;
}

export interface E2EContext {
  infra: TestInfrastructure;
  env: AppEnv;
  app: NestFastifyApplication;
  prisma: PrismaService;
  redis: Redis;
  close: () => Promise<void>;
}

function buildTestEnv(infra: TestInfrastructure, overrides: EnvSource): AppEnv {
  return makeTestEnv({
    DATABASE_URL: infra.databaseUrl,
    REDIS_URL: infra.redisUrl,
    ...overrides,
  });
}

async function connectRedis(url: string): Promise<Redis> {
  const client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 2 });
  await client.connect();
  return client;
}

export async function createIntegrationContext(
  overrides: EnvSource = {},
): Promise<IntegrationContext> {
  const infra = await startTestInfrastructure();
  const env = buildTestEnv(infra, overrides);
  applyEnvToProcess(env);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();
  const prisma = moduleRef.get(PrismaService);
  const redis = await connectRedis(infra.redisUrl);
  return {
    infra,
    env,
    app: moduleRef,
    prisma,
    redis,
    close: async () => {
      redis.disconnect();
      await moduleRef.close();
      await infra.stop();
    },
  };
}

export async function createE2EContext(overrides: EnvSource = {}): Promise<E2EContext> {
  const infra = await startTestInfrastructure();
  const env = buildTestEnv(infra, overrides);
  applyEnvToProcess(env);
  const app = await createApp(env);
  const prisma = app.get(PrismaService);
  const redis = await connectRedis(infra.redisUrl);
  return {
    infra,
    env,
    app,
    prisma,
    redis,
    close: async () => {
      redis.disconnect();
      await app.close();
      await infra.stop();
    },
  };
}
