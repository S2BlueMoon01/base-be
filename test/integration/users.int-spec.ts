import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import { AuthService } from '@/modules/auth';
import { AccessControlService } from '@/modules/roles';
import { UsersService } from '@/modules/users';

import { createIntegrationContext, type IntegrationContext } from '@test/helpers/app';
import { resetAndSeedDatabase, SEED_OPTIONS } from '@test/helpers/database';
import { createUserFactory } from '@test/helpers/factories';

let ctx: IntegrationContext;
let users: UsersService;
let accessControl: AccessControlService;
let auth: AuthService;
let adminId: string;

beforeAll(async () => {
  ctx = await createIntegrationContext();
  users = ctx.app.get(UsersService);
  accessControl = ctx.app.get(AccessControlService);
  auth = ctx.app.get(AuthService);
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await resetAndSeedDatabase(ctx.prisma);
  await ctx.redis.flushall();
  const admin = await ctx.prisma.user.findUniqueOrThrow({
    where: { email: SEED_OPTIONS.adminEmail },
  });
  adminId = admin.id;
});

describe('UsersService integration', () => {
  it('creates users with hashed password, default role, queued mail and audit log', async () => {
    const view = await users.create(
      { email: 'New.User@Example.com', displayName: 'New User', password: 'StrongPass123' },
      adminId,
    );

    expect(view.email).toBe('new.user@example.com');
    expect(view.roles).toEqual(['user']);
    const row = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: view.id },
      include: { roles: { include: { role: true } } },
    });
    expect(row.passwordHash).toMatch(/^scrypt\$/);
    expect(row.passwordHash).not.toBe('StrongPass123');
    expect(row.roles.map((entry) => entry.role.name)).toEqual(['user']);

    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'user.create', resourceId: view.id },
    });
    expect(audit).toMatchObject({ actorId: adminId, resourceType: 'user', resourceId: view.id });

    const queueKeys = await ctx.redis.keys('bull:mail:*');
    expect(queueKeys.length).toBeGreaterThan(0);
  });

  it('caches detail reads and invalidates the cache on update', async () => {
    const { user: target } = await createUserFactory(ctx.prisma);
    const cacheKey = `base-be-test:users:detail:${target.id}`;

    const first = await users.findOne(target.id);
    expect(first.cacheStatus).toBe('MISS');
    expect(await ctx.redis.get(cacheKey)).not.toBeNull();

    const second = await users.findOne(target.id);
    expect(second.cacheStatus).toBe('HIT');
    expect(second.user).toEqual(first.user);

    const updated = await users.update(target.id, { displayName: 'Renamed User' }, adminId);
    expect(updated.displayName).toBe('Renamed User');
    expect(await ctx.redis.get(cacheKey)).toBeNull();

    const afterUpdate = await users.findOne(target.id);
    expect(afterUpdate.cacheStatus).toBe('MISS');
    expect(afterUpdate.user.displayName).toBe('Renamed User');
  });

  it('invalidates cached permissions when roles change', async () => {
    const { user: target } = await createUserFactory(ctx.prisma);

    const before = await accessControl.getUserPermissions(target.id);
    expect(before).toEqual(['files:delete', 'files:read', 'files:write']);

    await users.update(target.id, { roles: ['admin'] }, adminId);
    expect(await ctx.redis.get(`base-be-test:perm:user:${target.id}`)).toBeNull();

    const after = await accessControl.getUserPermissions(target.id);
    expect(after).toContain('users:write');
    expect(after).toContain('audit:read');
  });

  it('soft deletes users, revokes sessions and hides them from reads', async () => {
    const { user: target, password } = await createUserFactory(ctx.prisma);
    const session = await auth.login({ email: target.email, password });
    await users.findOne(target.id);

    await users.remove(target.id, adminId);

    const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.status).toBe('DISABLED');
    const activeTokens = await ctx.prisma.refreshToken.count({
      where: { userId: target.id, revokedAt: null },
    });
    expect(activeTokens).toBe(0);
    expect(await ctx.redis.get(`base-be-test:users:detail:${target.id}`)).toBeNull();

    await expect(users.findOne(target.id)).rejects.toMatchObject({
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
    await expect(auth.login({ email: target.email, password })).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_CREDENTIALS,
    });
    await expect(auth.refresh({ refreshToken: session.refreshToken })).rejects.toMatchObject({
      code: ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    });
    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'user.delete', resourceId: target.id },
    });
    expect(audit?.actorId).toBe(adminId);
  });

  it('paginates active users with a signed cursor and search filter', async () => {
    const first = await createUserFactory(ctx.prisma, { displayName: 'Paged User A' });
    const second = await createUserFactory(ctx.prisma, { displayName: 'Paged User B' });
    const third = await createUserFactory(ctx.prisma, { displayName: 'Paged User C' });
    await users.remove(second.user.id, adminId);

    const page1 = await users.list({ search: 'Paged User', limit: 1 });
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await users.list({
      search: 'Paged User',
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const seen = new Set([page1.items[0]?.id, page2.items[0]?.id]);
    expect(seen).toEqual(new Set([first.user.id, third.user.id]));
  });

  it('rejects duplicate emails and unknown roles', async () => {
    const { user } = await createUserFactory(ctx.prisma);

    await expect(
      users.create(
        { email: user.email, displayName: 'Duplicate', password: 'StrongPass123' },
        adminId,
      ),
    ).rejects.toMatchObject({ status: 409, code: ERROR_CODES.CONFLICT });
    await expect(
      users.create(
        {
          email: 'other@example.com',
          displayName: 'Other',
          password: 'StrongPass123',
          roles: ['ghost'],
        },
        adminId,
      ),
    ).rejects.toMatchObject({ status: 400, code: ERROR_CODES.BAD_REQUEST });
  });
});
