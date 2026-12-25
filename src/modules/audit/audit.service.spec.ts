import { describe, expect, it, vi } from 'vitest';

import { requestContext } from '@/common/helpers/request-context';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import { createMockLogger } from '@/testing/mock-logger';

import { AuditService, toAuditLogView } from './audit.service';

import type { AuditLog } from '@prisma/client';

function makeRecord(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 'log-1',
    actorId: 'user-1',
    action: 'user.create',
    resourceType: 'user',
    resourceId: 'user-2',
    metadata: { password: 'secret', email: 'a@b.c' },
    ipAddress: '127.0.0.1',
    userAgent: 'vitest',
    requestId: 'req-1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function createPrismaMock() {
  return {
    auditLog: {
      create: vi.fn().mockResolvedValue(makeRecord()),
      count: vi.fn().mockResolvedValue(2),
      findMany: vi.fn().mockResolvedValue([makeRecord()]),
    },
  };
}

describe('toAuditLogView', () => {
  it('serializes timestamps to ISO strings', () => {
    expect(toAuditLogView(makeRecord())).toEqual({
      id: 'log-1',
      actorId: 'user-1',
      action: 'user.create',
      resourceType: 'user',
      resourceId: 'user-2',
      metadata: { password: 'secret', email: 'a@b.c' },
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
      requestId: 'req-1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });
});

describe('AuditService', () => {
  it('records entries with redacted metadata and request context defaults', async () => {
    const prisma = createPrismaMock();
    const logger = createMockLogger();
    const service = new AuditService(prisma as unknown as PrismaService, logger);

    await requestContext.run(
      { requestId: 'req-ctx', startedAt: 0, ip: '10.0.0.1', userAgent: 'agent' },
      async () => {
        await service.record({
          actorId: 'actor-1',
          action: 'user.create',
          resourceType: 'user',
          metadata: { password: 'hunter2', nested: { token: 'abc', ok: true } },
        });
      },
    );

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorId: 'actor-1',
        action: 'user.create',
        resourceType: 'user',
        resourceId: null,
        metadata: { password: '[REDACTED]', nested: { token: '[REDACTED]', ok: true } },
        ipAddress: '10.0.0.1',
        userAgent: 'agent',
        requestId: 'req-ctx',
      },
    });
  });

  it('uses explicit overrides and omits absent metadata', async () => {
    const prisma = createPrismaMock();
    const service = new AuditService(prisma as unknown as PrismaService, createMockLogger());

    await service.record({
      action: 'role.delete',
      resourceType: 'role',
      ipAddress: '1.2.3.4',
      userAgent: 'curl',
      requestId: 'req-explicit',
    });

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorId: null,
        action: 'role.delete',
        resourceType: 'role',
        resourceId: null,
        metadata: undefined,
        ipAddress: '1.2.3.4',
        userAgent: 'curl',
        requestId: 'req-explicit',
      },
    });
  });

  it('logs a warning instead of throwing when persistence fails', async () => {
    const prisma = createPrismaMock();
    prisma.auditLog.create.mockRejectedValue(new Error('db down'));
    const logger = createMockLogger();
    const service = new AuditService(prisma as unknown as PrismaService, logger);

    await expect(service.record({ action: 'x', resourceType: 'y' })).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'x', err: 'db down' },
      'audit log write failed',
    );
  });

  it('lists logs with filters, pagination and metadata', async () => {
    const prisma = createPrismaMock();
    const service = new AuditService(prisma as unknown as PrismaService, createMockLogger());

    const result = await service.list({
      page: 1,
      limit: 10,
      actorId: 'actor-1',
      action: 'user.create',
      resourceType: 'user',
    });

    expect(prisma.auditLog.count).toHaveBeenCalledWith({
      where: { actorId: 'actor-1', action: 'user.create', resourceType: 'user' },
    });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith({
      where: { actorId: 'actor-1', action: 'user.create', resourceType: 'user' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 10,
    });
    expect(result.items).toHaveLength(1);
    expect(result.meta).toEqual({
      page: 1,
      limit: 10,
      total: 2,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  });

  it('defaults page and limit when omitted', async () => {
    const prisma = createPrismaMock();
    const service = new AuditService(prisma as unknown as PrismaService, createMockLogger());

    await service.list({});

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 20,
    });
  });
});
