import { describe, expect, it, vi } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import { sha256Hex } from '@/common/helpers/crypto.helper';
import { encodeCursor } from '@/common/helpers/pagination.helper';
import { CacheService } from '@/infra/cache/cache.service';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import type { QueueService } from '@/infra/queue/queue.service';
import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { UsersService } from './users.service';

import type { AuditService } from '../audit';
import type { AccessControlService } from '../roles';

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'user@example.com',
    passwordHash: sha256Hex('hash'),
    displayName: 'User One',
    status: 'ACTIVE' as const,
    deletedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    roles: [{ role: { name: 'user' } }],
    ...overrides,
  };
}

function createContext() {
  const env = makeTestEnv();
  const redis = new FakeRedis();
  const cache = new CacheService(redis, createMockLogger(), env);
  const prisma = {
    user: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    role: { findMany: vi.fn() },
    refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma)),
  };
  const queue = { enqueueMail: vi.fn().mockResolvedValue(undefined) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const accessControl = { invalidateUser: vi.fn().mockResolvedValue(undefined) };
  const service = new UsersService(
    prisma as unknown as PrismaService,
    cache,
    queue as unknown as QueueService,
    audit as unknown as AuditService,
    accessControl as unknown as AccessControlService,
    env,
  );
  return { env, redis, prisma, queue, audit, accessControl, service };
}

describe('UsersService.create', () => {
  it('creates a user with hashed password, default role, welcome mail and audit', async () => {
    const { prisma, queue, audit, service } = createContext();
    prisma.role.findMany.mockResolvedValue([{ id: 'role-user', name: 'user' }]);
    prisma.user.create.mockResolvedValue(userRow());

    const view = await service.create(
      { email: '  USER@Example.com ', displayName: 'User One', password: 'StrongPass123' },
      'actor-1',
    );

    expect(prisma.role.findMany).toHaveBeenCalledWith({
      where: { name: { in: ['user'] } },
      select: { id: true, name: true },
    });
    const createArgs = prisma.user.create.mock.calls[0]![0];
    expect(createArgs.data.email).toBe('user@example.com');
    expect(createArgs.data.passwordHash).not.toBe('StrongPass123');
    expect(createArgs.data.passwordHash).toMatch(/^scrypt\$/);
    expect(createArgs.data.roles).toEqual({ create: [{ roleId: 'role-user' }] });
    expect(queue.enqueueMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'user@example.com', subject: 'Welcome to Base BE' }),
    );
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'actor-1',
      action: 'user.create',
      resourceType: 'user',
      resourceId: 'user-1',
      metadata: { email: 'user@example.com', roles: ['user'] },
    });
    expect(view).toEqual({
      id: 'user-1',
      email: 'user@example.com',
      displayName: 'User One',
      status: 'ACTIVE',
      roles: ['user'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
  });

  it('rejects unknown roles', async () => {
    const { prisma, service } = createContext();
    prisma.role.findMany.mockResolvedValue([{ id: 'role-admin', name: 'admin' }]);

    await expect(
      service.create(
        { email: 'a@b.co', displayName: 'A', password: 'StrongPass123', roles: ['admin', 'ghost'] },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.BAD_REQUEST,
      message: 'Unknown roles: ghost',
    });
  });

  it('maps duplicate email errors to a conflict and rethrows others', async () => {
    const { prisma, service } = createContext();
    prisma.role.findMany.mockResolvedValue([{ id: 'role-user', name: 'user' }]);
    prisma.user.create.mockRejectedValueOnce(
      Object.assign(new Error('dup'), { name: 'PrismaClientKnownRequestError', code: 'P2002' }),
    );

    await expect(
      service.create({ email: 'a@b.co', displayName: 'A', password: 'StrongPass123' }, null),
    ).rejects.toMatchObject({ status: 409, code: ERROR_CODES.CONFLICT });

    const failure = new Error('db offline');
    prisma.user.create.mockRejectedValueOnce(failure);
    await expect(
      service.create({ email: 'a@b.co', displayName: 'A', password: 'StrongPass123' }, null),
    ).rejects.toBe(failure);
  });
});

describe('UsersService.list', () => {
  it('returns a cursor page with one extra row consumed as lookahead', async () => {
    const { prisma, service, env } = createContext();
    prisma.user.findMany.mockResolvedValue([
      userRow({ id: 'u3', createdAt: new Date('2026-01-03T00:00:00.000Z') }),
      userRow({ id: 'u2', createdAt: new Date('2026-01-02T00:00:00.000Z') }),
      userRow({ id: 'u1', createdAt: new Date('2026-01-01T00:00:00.000Z') }),
    ]);

    const result = await service.list({ limit: 2 });

    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { deletedAt: null },
      include: { roles: { include: { role: { select: { name: true } } } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 3,
    });
    expect(result.items.map((item) => item.id)).toEqual(['u3', 'u2']);
    expect(result.limit).toBe(2);
    expect(result.nextCursor).toBe(
      encodeCursor({ createdAt: '2026-01-02T00:00:00.000Z', id: 'u2' }, env.CURSOR_SECRET),
    );
  });

  it('omits the next cursor on the last page and applies filters', async () => {
    const { prisma, service } = createContext();
    prisma.user.findMany.mockResolvedValue([userRow()]);

    const result = await service.list({ search: 'ali', status: 'ACTIVE' });

    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        OR: [
          { email: { contains: 'ali', mode: 'insensitive' } },
          { displayName: { contains: 'ali', mode: 'insensitive' } },
        ],
      },
      include: { roles: { include: { role: { select: { name: true } } } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 21,
    });
    expect(result.nextCursor).toBeNull();
  });

  it('decodes the cursor into a keyset predicate', async () => {
    const { prisma, service, env } = createContext();
    prisma.user.findMany.mockResolvedValue([]);
    const cursor = encodeCursor(
      { createdAt: '2026-01-02T00:00:00.000Z', id: 'u2' },
      env.CURSOR_SECRET,
    );

    await service.list({ cursor, limit: 5 });

    const args = prisma.user.findMany.mock.calls[0]![0];
    expect(args.take).toBe(6);
    expect(args.where).toEqual({
      deletedAt: null,
      AND: [
        {
          OR: [
            { createdAt: { lt: new Date('2026-01-02T00:00:00.000Z') } },
            { createdAt: new Date('2026-01-02T00:00:00.000Z'), id: { lt: 'u2' } },
          ],
        },
      ],
    });
  });

  it('rejects tampered cursors', async () => {
    const { service } = createContext();

    await expect(service.list({ cursor: 'bad.cursor' })).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.INVALID_CURSOR,
    });
  });
});

describe('UsersService.findOne', () => {
  it('caches detail reads and reports HIT/MISS', async () => {
    const { prisma, service, redis } = createContext();
    prisma.user.findFirst.mockResolvedValue(userRow());

    const first = await service.findOne('user-1');
    expect(first.cacheStatus).toBe('MISS');
    expect(first.user.id).toBe('user-1');
    expect(await redis.get('base-be-test:users:detail:user-1')).not.toBeNull();
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);

    const second = await service.findOne('user-1');
    expect(second.cacheStatus).toBe('HIT');
    expect(second.user).toEqual(first.user);
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
  });

  it('throws not found for missing or soft-deleted users', async () => {
    const { prisma, service } = createContext();
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.findOne('ghost')).rejects.toMatchObject({
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { id: 'ghost', deletedAt: null },
      include: { roles: { include: { role: { select: { name: true } } } } },
    });
  });
});

describe('UsersService.update', () => {
  it('updates fields, invalidates the cache and audits', async () => {
    const { prisma, service, accessControl, audit, redis } = createContext();
    prisma.user.findFirst.mockResolvedValue({ id: 'user-1', email: 'user@example.com' });
    prisma.user.update.mockResolvedValue(userRow({ displayName: 'Renamed' }));

    const result = await service.update('user-1', { displayName: 'Renamed' }, 'actor-1');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { displayName: 'Renamed' },
      include: { roles: { include: { role: { select: { name: true } } } } },
    });
    expect(result.displayName).toBe('Renamed');
    expect(accessControl.invalidateUser).not.toHaveBeenCalled();
    expect(await redis.get('base-be-test:users:detail:user-1')).toBeNull();
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'actor-1',
      action: 'user.update',
      resourceType: 'user',
      resourceId: 'user-1',
      metadata: { fields: ['displayName'], roles: undefined },
    });
  });

  it('replaces roles and invalidates the permission cache', async () => {
    const { prisma, service, accessControl } = createContext();
    prisma.user.findFirst.mockResolvedValue({ id: 'user-1', email: 'user@example.com' });
    prisma.role.findMany.mockResolvedValue([{ id: 'role-admin', name: 'admin' }]);
    prisma.user.update.mockResolvedValue(
      userRow({ roles: [{ role: { name: 'admin' } }], status: 'DISABLED' }),
    );

    const result = await service.update(
      'user-1',
      { roles: ['admin'], status: 'DISABLED', password: 'AnotherPass123' },
      null,
    );

    const args = prisma.user.update.mock.calls[0]![0];
    expect(args.data.roles).toEqual({ deleteMany: {}, create: [{ roleId: 'role-admin' }] });
    expect(args.data.status).toBe('DISABLED');
    expect(args.data.passwordHash).toMatch(/^scrypt\$/);
    expect(accessControl.invalidateUser).toHaveBeenCalledWith('user-1');
    expect(result.roles).toEqual(['admin']);
  });

  it('invalidates the permission cache when only the status changes', async () => {
    const { prisma, service, accessControl } = createContext();
    prisma.user.findFirst.mockResolvedValue({ id: 'user-1', email: 'user@example.com' });
    prisma.user.update.mockResolvedValue(userRow({ status: 'DISABLED' }));

    const result = await service.update('user-1', { status: 'DISABLED' }, null);

    expect(result.status).toBe('DISABLED');
    expect(accessControl.invalidateUser).toHaveBeenCalledWith('user-1');
  });

  it('maps missing rows and deletion races to not found', async () => {
    const { prisma, service } = createContext();
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(service.update('ghost', {}, null)).rejects.toMatchObject({ status: 404 });

    prisma.user.findFirst.mockResolvedValueOnce({ id: 'user-1', email: 'u@e.co' });
    prisma.user.update.mockRejectedValueOnce(
      Object.assign(new Error('gone'), { name: 'PrismaClientKnownRequestError', code: 'P2025' }),
    );
    await expect(service.update('user-1', {}, null)).rejects.toMatchObject({ status: 404 });

    prisma.user.findFirst.mockResolvedValueOnce({ id: 'user-1', email: 'u@e.co' });
    const failure = new Error('unexpected');
    prisma.user.update.mockRejectedValueOnce(failure);
    await expect(service.update('user-1', {}, null)).rejects.toBe(failure);
  });
});

describe('UsersService.remove', () => {
  it('soft deletes, revokes sessions, invalidates caches and audits', async () => {
    const { prisma, service, accessControl, audit, redis } = createContext();
    prisma.user.findFirst.mockResolvedValue({ id: 'user-2', email: 'two@example.com' });
    await redis.set('base-be-test:users:detail:user-2', '{"id":"user-2"}');

    await service.remove('user-2', 'actor-1');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-2' },
      data: { deletedAt: expect.any(Date), status: 'DISABLED' },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-2', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(await redis.get('base-be-test:users:detail:user-2')).toBeNull();
    expect(accessControl.invalidateUser).toHaveBeenCalledWith('user-2');
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'actor-1',
      action: 'user.delete',
      resourceType: 'user',
      resourceId: 'user-2',
      metadata: { email: 'two@example.com' },
    });
  });

  it('forbids deleting yourself and reports missing users', async () => {
    const { service, prisma } = createContext();

    await expect(service.remove('actor-1', 'actor-1')).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.CANNOT_DELETE_SELF,
    });
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(service.remove('ghost', 'actor-1')).rejects.toMatchObject({ status: 404 });
  });
});
