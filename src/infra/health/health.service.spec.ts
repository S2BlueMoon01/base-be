import { describe, expect, it, vi } from 'vitest';

import { APP_VERSION } from '@/common/constants';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { HealthController } from './health.controller';
import { HealthService } from './health.service';

import type { FastifyReply } from 'fastify';

function setup(options: { databaseUp?: boolean; redis?: FakeRedis } = {}) {
  const logger = createMockLogger();
  const queryRaw = vi.fn(() =>
    options.databaseUp === false
      ? Promise.reject(new Error('db down'))
      : Promise.resolve([{ '?column?': 1 }]),
  );
  const prisma = {
    $queryRaw: queryRaw as unknown as PrismaService['$queryRaw'],
  } as unknown as PrismaService;
  const redis = options.redis ?? new FakeRedis();
  const service = new HealthService(prisma, redis, logger);
  return { service, redis, logger };
}

function createReply() {
  const reply = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(payload: unknown) {
      reply.body = payload;
      return reply;
    },
  };
  return reply;
}

describe('HealthService', () => {
  it('reports liveness with version and uptime', () => {
    const { service } = setup();

    const result = service.liveness();

    expect(result).toMatchObject({ status: 'ok', version: APP_VERSION });
    expect(result.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });

  it('reports ready when both database and redis respond', async () => {
    const { service } = setup();

    await expect(service.readiness()).resolves.toEqual({
      status: 'ok',
      checks: { database: 'up', redis: 'up' },
    });
  });

  it('reports not ready when the database is down', async () => {
    const { service, logger } = setup({ databaseUp: false });

    await expect(service.readiness()).resolves.toEqual({
      status: 'error',
      checks: { database: 'down', redis: 'up' },
    });
    expect(logger.warn).toHaveBeenCalledWith({ err: 'db down' }, 'health check: database is down');
  });

  it('reports not ready when redis is down', async () => {
    const { service, logger } = setup({ redis: new FakeRedis({ unavailable: true }) });

    await expect(service.readiness()).resolves.toEqual({
      status: 'error',
      checks: { database: 'up', redis: 'down' },
    });
    expect(logger.warn).toHaveBeenCalledWith(
      { err: 'FakeRedis is unavailable' },
      'health check: redis is down',
    );
  });

  it('treats an unexpected redis reply as down', async () => {
    const redis = new FakeRedis();
    redis.ping = () => Promise.resolve('NOPE');
    const { service } = setup({ redis });

    await expect(service.readiness()).resolves.toMatchObject({
      status: 'error',
      checks: { redis: 'down' },
    });
  });
});

describe('HealthController', () => {
  it('sends liveness payload with status 200', () => {
    const { service } = setup();
    const controller = new HealthController(service);
    const reply = createReply();

    controller.liveness(reply as unknown as FastifyReply);

    expect(reply.statusCode).toBe(200);
    expect(reply.body).toMatchObject({ status: 'ok' });
  });

  it('sends readiness payload with 200 or 503', async () => {
    const healthy = new HealthController(setup().service);
    const okReply = createReply();
    await healthy.readiness(okReply as unknown as FastifyReply);
    expect(okReply.statusCode).toBe(200);
    expect(okReply.body).toMatchObject({ status: 'ok' });

    const degraded = new HealthController(setup({ databaseUp: false }).service);
    const failReply = createReply();
    await degraded.readiness(failReply as unknown as FastifyReply);
    expect(failReply.statusCode).toBe(503);
    expect(failReply.body).toMatchObject({ status: 'error' });
  });
});
