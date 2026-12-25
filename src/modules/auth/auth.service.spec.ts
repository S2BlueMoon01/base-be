import { beforeAll, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import { sha256Hex } from '@/common/helpers/crypto.helper';
import { addSeconds, nowUtc } from '@/common/helpers/date.helper';
import { hashPassword } from '@/common/helpers/password.helper';
import type { PrismaService } from '@/infra/prisma/prisma.service';

import { makeTestEnv } from '@test/helpers/test-env';

import { AuthService } from './auth.service';

import type { AuditService } from '../audit';
import type { AccessControlService } from '../roles';
import type { TokenService } from './token.service';

let passwordHash = '';

beforeAll(async () => {
  passwordHash = await hashPassword('StrongPass123');
});

function createContext() {
  const prisma = {
    user: { findFirst: vi.fn() },
    refreshToken: {
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma)),
  };
  const tokens = {
    signAccessToken: vi.fn(async ({ id }: { id: string }) => ({
      accessToken: `access-${id}`,
      expiresIn: 900,
    })),
  };
  const accessControl = {
    getUserRoles: vi.fn().mockResolvedValue(['user']),
    getAccessSnapshot: vi.fn(),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const env = makeTestEnv();
  const service = new AuthService(
    prisma as unknown as PrismaService,
    tokens as unknown as TokenService,
    accessControl as unknown as AccessControlService,
    audit as unknown as AuditService,
    env,
  );
  return { prisma, tokens, accessControl, audit, env, service };
}

function activeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'user@example.com',
    displayName: 'User One',
    passwordHash,
    status: 'ACTIVE',
    ...overrides,
  };
}

function refreshRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rt-1',
    userId: 'user-1',
    familyId: 'family-1',
    tokenHash: sha256Hex('raw-refresh'),
    expiresAt: addSeconds(nowUtc(), 3600),
    revokedAt: null,
    replacedById: null,
    ipAddress: null,
    userAgent: null,
    createdAt: nowUtc(),
    user: {
      id: 'user-1',
      email: 'user@example.com',
      displayName: 'User One',
      status: 'ACTIVE',
      deletedAt: null,
    },
    ...overrides,
  };
}

describe('AuthService.login', () => {
  it('issues tokens, stores the hashed refresh token and audits the login', async () => {
    const { prisma, service, env } = createContext();
    prisma.user.findFirst.mockResolvedValue(activeUser());

    const result = await service.login(
      { email: '  USER@example.com ', password: 'StrongPass123' },
      { ip: '127.0.0.1', userAgent: 'vitest' },
    );

    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: 'user@example.com', deletedAt: null },
      select: {
        id: true,
        email: true,
        displayName: true,
        passwordHash: true,
        status: true,
      },
    });
    expect(result).toMatchObject({
      accessToken: 'access-user-1',
      tokenType: 'Bearer',
      expiresIn: 900,
      refreshExpiresIn: env.JWT_REFRESH_TTL_SEC,
      user: {
        id: 'user-1',
        email: 'user@example.com',
        displayName: 'User One',
        roles: ['user'],
      },
    });
    expect(result.refreshToken).toMatch(/^[A-Za-z0-9_-]+$/);
    const created = prisma.refreshToken.create.mock.calls[0]![0].data;
    expect(created.tokenHash).toBe(sha256Hex(result.refreshToken));
    expect(created.tokenHash).not.toBe(result.refreshToken);
    expect(created.ipAddress).toBe('127.0.0.1');
    expect(created.userAgent).toBe('vitest');
    expect(created.familyId).toEqual(expect.any(String));
  });

  it('rejects unknown users and wrong passwords with the same error', async () => {
    const { prisma, service } = createContext();
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.login({ email: 'ghost@example.com', password: 'StrongPass123' }),
    ).rejects.toMatchObject({ status: 401, code: ERROR_CODES.INVALID_CREDENTIALS });

    prisma.user.findFirst.mockResolvedValueOnce(activeUser());
    await expect(
      service.login({ email: 'user@example.com', password: 'wrong-password' }),
    ).rejects.toMatchObject({ status: 401, code: ERROR_CODES.INVALID_CREDENTIALS });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects disabled accounts', async () => {
    const { prisma, service } = createContext();
    prisma.user.findFirst.mockResolvedValue(activeUser({ status: 'DISABLED' }));

    await expect(
      service.login({ email: 'user@example.com', password: 'StrongPass123' }),
    ).rejects.toMatchObject({ status: 403, code: ERROR_CODES.ACCOUNT_DISABLED });
  });
});

describe('AuthService.refresh', () => {
  it('rotates the refresh token and returns a fresh access token', async () => {
    const { prisma, service } = createContext();
    prisma.refreshToken.findUnique.mockResolvedValue(refreshRecord());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.refresh({
      refreshToken: 'raw-refresh',
      ip: '10.0.0.1',
      userAgent: 'agent',
    });

    expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: sha256Hex('raw-refresh') } }),
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'rt-1', revokedAt: null },
      data: { revokedAt: expect.any(Date), replacedById: expect.any(String) },
    });
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    const created = prisma.refreshToken.create.mock.calls[0]![0].data;
    expect(created.familyId).toBe('family-1');
    expect(created.tokenHash).toBe(sha256Hex(result.refreshToken));
    expect(created.ipAddress).toBe('10.0.0.1');
    expect(result.refreshToken).not.toBe('raw-refresh');
    expect(result.accessToken).toBe('access-user-1');
  });

  it('rejects unknown refresh tokens', async () => {
    const { prisma, service } = createContext();
    prisma.refreshToken.findUnique.mockResolvedValue(null);

    await expect(service.refresh({ refreshToken: 'nope' })).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_REFRESH_TOKEN,
    });
  });

  it('detects reuse, revokes the whole family and audits the event', async () => {
    const { prisma, service, audit } = createContext();
    prisma.refreshToken.findUnique.mockResolvedValue(refreshRecord({ revokedAt: nowUtc() }));

    await expect(service.refresh({ refreshToken: 'raw-refresh' })).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'family-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'user-1',
      action: 'auth.refresh_reuse',
      resourceType: 'session',
      resourceId: 'family-1',
    });
  });

  it('treats a lost rotation race as reuse', async () => {
    const { prisma, service, audit } = createContext();
    prisma.refreshToken.findUnique.mockResolvedValue(refreshRecord());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.refresh({ refreshToken: 'raw-refresh' })).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).toHaveBeenLastCalledWith({
      where: { familyId: 'family-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.refresh_reuse' }),
    );
  });

  it('rejects expired refresh tokens', async () => {
    const { prisma, service } = createContext();
    prisma.refreshToken.findUnique.mockResolvedValue(
      refreshRecord({ expiresAt: addSeconds(nowUtc(), -10) }),
    );

    await expect(service.refresh({ refreshToken: 'raw-refresh' })).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.REFRESH_TOKEN_EXPIRED,
    });
  });

  it('rejects tokens belonging to deleted or disabled users', async () => {
    const { prisma, service } = createContext();
    prisma.refreshToken.findUnique.mockResolvedValueOnce(
      refreshRecord({ user: { ...refreshRecord().user, deletedAt: nowUtc() } }),
    );
    await expect(service.refresh({ refreshToken: 'raw-refresh' })).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_REFRESH_TOKEN,
    });

    prisma.refreshToken.findUnique.mockResolvedValueOnce(
      refreshRecord({ user: { ...refreshRecord().user, status: 'DISABLED' } }),
    );
    await expect(service.refresh({ refreshToken: 'raw-refresh' })).rejects.toMatchObject({
      status: 403,
      code: ERROR_CODES.ACCOUNT_DISABLED,
    });
  });
});

describe('AuthService.logout', () => {
  it('revokes a provided refresh token', async () => {
    const { prisma, service } = createContext();

    await service.logout('raw-refresh');

    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: sha256Hex('raw-refresh'), revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('is a no-op when no token is provided', async () => {
    const { prisma, service } = createContext();

    await service.logout();
    await service.logout('   ');

    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('revokes every session for logout-all and audits it', async () => {
    const { prisma, service, audit } = createContext();

    await service.logoutAll('user-1');

    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'user-1',
      action: 'auth.logout_all',
      resourceType: 'session',
      resourceId: 'user-1',
    });
  });
});

describe('AuthService.me', () => {
  it('returns the profile with roles and permissions', async () => {
    const { prisma, service, accessControl } = createContext();
    prisma.user.findFirst.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      displayName: 'User One',
    });
    accessControl.getAccessSnapshot.mockResolvedValue({
      roles: ['user'],
      permissions: ['files:read'],
      active: true,
    });

    await expect(service.me('user-1')).resolves.toEqual({
      id: 'user-1',
      email: 'user@example.com',
      displayName: 'User One',
      roles: ['user'],
      permissions: ['files:read'],
    });
  });

  it('defaults to empty roles and permissions when no snapshot exists', async () => {
    const { prisma, service, accessControl } = createContext();
    prisma.user.findFirst.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      displayName: 'User One',
    });
    accessControl.getAccessSnapshot.mockResolvedValue(null);

    await expect(service.me('user-1')).resolves.toMatchObject({ roles: [], permissions: [] });
  });

  it('rejects tokens for users that no longer exist', async () => {
    const { prisma, service } = createContext();
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.me('ghost')).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_TOKEN,
    });
  });
});
