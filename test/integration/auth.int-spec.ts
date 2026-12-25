import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import { sha256Hex } from '@/common/helpers/crypto.helper';
import { AuthService, TokenService } from '@/modules/auth';
import { AccessControlService } from '@/modules/roles';

import { createIntegrationContext, type IntegrationContext } from '@test/helpers/app';
import { resetAndSeedDatabase, SEED_OPTIONS } from '@test/helpers/database';
import { createUserFactory } from '@test/helpers/factories';

let ctx: IntegrationContext;

beforeAll(async () => {
  ctx = await createIntegrationContext();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await resetAndSeedDatabase(ctx.prisma);
  await ctx.redis.flushall();
});

function adminCredentials() {
  return { email: SEED_OPTIONS.adminEmail, password: SEED_OPTIONS.adminPassword };
}

describe('AuthService integration', () => {
  it('persists hashed refresh tokens and records the login audit log', async () => {
    const auth = ctx.app.get(AuthService);

    const result = await auth.login(adminCredentials(), {
      ip: '127.0.0.1',
      userAgent: 'integration-test',
    });

    expect(result.user).toMatchObject({ email: SEED_OPTIONS.adminEmail, roles: ['admin'] });
    const stored = await ctx.prisma.refreshToken.findFirst({
      where: { userId: result.user.id },
    });
    expect(stored).not.toBeNull();
    expect(stored?.tokenHash).toBe(sha256Hex(result.refreshToken));
    expect(stored?.tokenHash).not.toBe(result.refreshToken);
    expect(stored?.ipAddress).toBe('127.0.0.1');
    expect(stored?.userAgent).toBe('integration-test');
    expect(stored?.revokedAt).toBeNull();

    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'auth.login', actorId: result.user.id },
    });
    expect(audit).not.toBeNull();
    expect(audit?.metadata).toEqual({ email: SEED_OPTIONS.adminEmail });
  });

  it('rotates refresh tokens and revokes the family when a rotated token is reused', async () => {
    const auth = ctx.app.get(AuthService);
    const login = await auth.login(adminCredentials());
    const first = await ctx.prisma.refreshToken.findFirstOrThrow({
      where: { userId: login.user.id },
    });

    const refreshed = await auth.refresh({
      refreshToken: login.refreshToken,
      ip: '10.0.0.1',
      userAgent: 'rotated',
    });
    expect(refreshed.refreshToken).not.toBe(login.refreshToken);
    expect(refreshed.accessToken).not.toBe(login.accessToken);

    const rotatedRow = await ctx.prisma.refreshToken.findUniqueOrThrow({ where: { id: first.id } });
    expect(rotatedRow.revokedAt).not.toBeNull();
    expect(rotatedRow.replacedById).not.toBeNull();
    const child = await ctx.prisma.refreshToken.findUniqueOrThrow({
      where: { id: rotatedRow.replacedById ?? '' },
    });
    expect(child.familyId).toBe(first.familyId);
    expect(child.revokedAt).toBeNull();
    expect(child.ipAddress).toBe('10.0.0.1');

    await expect(auth.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    });

    const family = await ctx.prisma.refreshToken.findMany({
      where: { familyId: first.familyId },
    });
    expect(family.length).toBeGreaterThanOrEqual(2);
    expect(family.every((token) => token.revokedAt !== null)).toBe(true);
    const reuseAudit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'auth.refresh_reuse', resourceId: first.familyId },
    });
    expect(reuseAudit).not.toBeNull();

    await expect(auth.refresh({ refreshToken: refreshed.refreshToken })).rejects.toMatchObject({
      code: ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    });
  });

  it('revokes one token on logout and every session on logout-all', async () => {
    const auth = ctx.app.get(AuthService);
    const first = await auth.login(adminCredentials());
    const second = await auth.login(adminCredentials());

    await auth.logout(first.refreshToken);
    const firstRow = await ctx.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: sha256Hex(first.refreshToken) },
    });
    const secondRow = await ctx.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: sha256Hex(second.refreshToken) },
    });
    expect(firstRow.revokedAt).not.toBeNull();
    expect(secondRow.revokedAt).toBeNull();

    await auth.logoutAll(first.user.id);
    const remaining = await ctx.prisma.refreshToken.count({
      where: { userId: first.user.id, revokedAt: null },
    });
    expect(remaining).toBe(0);
    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'auth.logout_all', actorId: first.user.id },
    });
    expect(audit).not.toBeNull();
  });

  it('returns profile with roles and permissions and blocks disabled accounts', async () => {
    const auth = ctx.app.get(AuthService);
    const login = await auth.login(adminCredentials());

    const me = await auth.me(login.user.id);
    expect(me.roles).toEqual(['admin']);
    expect(me.permissions).toContain('audit:read');

    await ctx.prisma.user.update({
      where: { id: login.user.id },
      data: { status: 'DISABLED' },
    });
    await expect(auth.login(adminCredentials())).rejects.toMatchObject({
      status: 403,
      code: ERROR_CODES.ACCOUNT_DISABLED,
    });
    await expect(auth.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({
      status: 403,
      code: ERROR_CODES.ACCOUNT_DISABLED,
    });
  });

  it('caches access snapshots in Redis and refreshes them after invalidation', async () => {
    const accessControl = ctx.app.get(AccessControlService);
    const { user } = await createUserFactory(ctx.prisma);

    const initial = await accessControl.getUserPermissions(user.id);
    expect(initial).toEqual(['files:delete', 'files:read', 'files:write']);
    const cacheKey = `base-be-test:perm:user:${user.id}`;
    expect(await ctx.redis.get(cacheKey)).not.toBeNull();

    await accessControl.invalidateUser(user.id);
    expect(await ctx.redis.get(cacheKey)).toBeNull();
  });

  it('signs and verifies access tokens with the configured secret', async () => {
    const tokens = ctx.app.get(TokenService);

    const signed = await tokens.signAccessToken({
      id: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
    });
    await expect(tokens.verifyAccessToken(signed.accessToken)).resolves.toMatchObject({
      sub: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
      typ: 'access',
    });
    await expect(tokens.verifyAccessToken('not-a-jwt')).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_TOKEN,
    });
  });
});
