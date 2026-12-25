import { describe, expect, it, vi } from 'vitest';

import { ALL_PERMISSIONS, ROLE_NAMES } from '@/common/auth/permissions';
import { CacheService } from '@/infra/cache/cache.service';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import { FakeRedis } from '@/testing/fake-redis';
import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { AccessControlService } from './access-control.service';

interface PrismaUserRow {
  status: 'ACTIVE' | 'DISABLED';
  roles: {
    role: {
      name: string;
      permissions: { permission: { action: string } }[];
    };
  }[];
}

function userRow(
  status: PrismaUserRow['status'],
  roles: { name: string; actions: string[] }[],
): PrismaUserRow {
  return {
    status,
    roles: roles.map((role) => ({
      role: {
        name: role.name,
        permissions: role.actions.map((action) => ({ permission: { action } })),
      },
    })),
  };
}

function createContext() {
  const redis = new FakeRedis();
  const env = makeTestEnv();
  const logger = createMockLogger();
  const cache = new CacheService(redis, logger, env);
  const findFirst = vi.fn();
  const service = new AccessControlService(
    { user: { findFirst } } as unknown as PrismaService,
    cache,
    env,
  );
  return { redis, env, cache, findFirst, service };
}

describe('AccessControlService', () => {
  it('loads the snapshot from the database, caches it, then serves cache hits', async () => {
    const { findFirst, service, redis, env } = createContext();
    findFirst.mockResolvedValue(
      userRow('ACTIVE', [{ name: ROLE_NAMES.USER, actions: ['files:write', 'files:read'] }]),
    );

    const first = await service.getAccessSnapshot('user-1');
    expect(first).toEqual({
      roles: [ROLE_NAMES.USER],
      permissions: ['files:read', 'files:write'],
      active: true,
    });
    expect(findFirst).toHaveBeenCalledTimes(1);
    const ttl = await redis.pttl(`base-be-test:perm:user:user-1`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(env.PERMISSIONS_CACHE_TTL_SEC * 1000);

    const second = await service.getAccessSnapshot('user-1');
    expect(second).toEqual(first);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it('grants every permission to admins and dedupes role permissions', async () => {
    const { findFirst, service } = createContext();
    findFirst.mockResolvedValueOnce(userRow('ACTIVE', [{ name: ROLE_NAMES.ADMIN, actions: [] }]));

    const admin = await service.getAccessSnapshot('admin-1');
    expect(admin?.permissions).toEqual(ALL_PERMISSIONS);

    findFirst.mockResolvedValueOnce(
      userRow('ACTIVE', [
        { name: 'editor', actions: ['users:read', 'files:read'] },
        { name: 'viewer', actions: ['files:read', 'audit:read'] },
      ]),
    );

    const multi = await service.getAccessSnapshot('user-2');
    expect(multi).toEqual({
      roles: ['editor', 'viewer'],
      permissions: ['audit:read', 'files:read', 'users:read'],
      active: true,
    });
  });

  it('marks disabled users as inactive', async () => {
    const { findFirst, service } = createContext();
    findFirst.mockResolvedValue(userRow('DISABLED', []));

    await expect(service.getAccessSnapshot('user-3')).resolves.toEqual({
      roles: [],
      permissions: [],
      active: false,
    });
  });

  it('returns null for missing users without caching them', async () => {
    const { findFirst, service, redis } = createContext();
    findFirst.mockResolvedValue(null);

    await expect(service.getAccessSnapshot('ghost')).resolves.toBeNull();
    expect(await redis.get('base-be-test:perm:user:ghost')).toBeNull();
    await expect(service.getUserRoles('ghost')).resolves.toEqual([]);
    await expect(service.getUserPermissions('ghost')).resolves.toEqual([]);
    await expect(service.hasPermission('ghost', 'files:read')).resolves.toBe(false);
  });

  it('exposes roles, permissions and individual permission checks', async () => {
    const { findFirst, service } = createContext();
    findFirst.mockResolvedValue(
      userRow('ACTIVE', [{ name: ROLE_NAMES.USER, actions: ['files:read'] }]),
    );

    await expect(service.getUserRoles('user-1')).resolves.toEqual([ROLE_NAMES.USER]);
    await expect(service.getUserPermissions('user-1')).resolves.toEqual(['files:read']);
    await expect(service.hasPermission('user-1', 'files:read')).resolves.toBe(true);
    await expect(service.hasPermission('user-1', 'users:read')).resolves.toBe(false);
  });

  it('invalidates one user and all users on demand', async () => {
    const { findFirst, service, redis } = createContext();
    findFirst.mockResolvedValue(
      userRow('ACTIVE', [{ name: ROLE_NAMES.USER, actions: ['files:read'] }]),
    );

    await service.getUserPermissions('user-1');
    await service.getUserPermissions('user-2');
    await service.invalidateUser('user-1');
    expect(await redis.get('base-be-test:perm:user:user-1')).toBeNull();
    expect(await redis.get('base-be-test:perm:user:user-2')).not.toBeNull();

    await service.invalidateAll();
    expect(redis.keys()).toEqual([]);
  });

  it('degrades to the database when Redis is unavailable', async () => {
    const { findFirst, service, redis } = createContext();
    findFirst.mockResolvedValue(
      userRow('ACTIVE', [{ name: ROLE_NAMES.USER, actions: ['files:read'] }]),
    );
    redis.setUnavailable(true);

    await expect(service.getUserPermissions('user-1')).resolves.toEqual(['files:read']);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });
});
