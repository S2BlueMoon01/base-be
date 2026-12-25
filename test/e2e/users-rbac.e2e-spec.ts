import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import { randomUuid } from '@/common/helpers/crypto.helper';
import type { AuditLogView } from '@/modules/audit';
import type { RoleView } from '@/modules/roles';
import type { UserView } from '@/modules/users';

import { createE2EContext, type E2EContext } from '@test/helpers/app';
import { resetAndSeedDatabase, SEED_OPTIONS } from '@test/helpers/database';
import { bearer, header, loginAs, type ApiEnvelope, type ApiErrorBody } from '@test/helpers/http';

let ctx: E2EContext;

beforeAll(async () => {
  ctx = await createE2EContext();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await resetAndSeedDatabase(ctx.prisma);
  await ctx.redis.flushall();
});

describe('Users, roles and audit (e2e)', () => {
  it('forbids demo users from admin endpoints while keeping their own permissions', async () => {
    const demo = await loginAs(ctx.app, SEED_OPTIONS.userEmail, SEED_OPTIONS.userPassword);

    const filesRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/files',
      headers: bearer(demo.accessToken),
    });
    expect(filesRes.statusCode).toBe(200);
    expect(filesRes.json<ApiEnvelope<unknown[]>>().data).toEqual([]);

    const forbiddenRequests: {
      method: 'GET' | 'POST';
      url: string;
      payload?: Record<string, unknown>;
    }[] = [
      { method: 'GET', url: '/api/v1/users' },
      { method: 'GET', url: '/api/v1/roles' },
      { method: 'GET', url: '/api/v1/roles/permissions' },
      { method: 'GET', url: '/api/v1/audit-logs' },
      {
        method: 'POST',
        url: '/api/v1/users',
        payload: {
          email: 'blocked@example.com',
          displayName: 'Blocked',
          password: 'StrongPass123',
        },
      },
    ];
    for (const request of forbiddenRequests) {
      const response = await ctx.app.inject({
        method: request.method,
        url: request.url,
        headers: bearer(demo.accessToken),
        payload: request.payload,
      });
      expect(response.statusCode).toBe(403);
      const error = response.json<ApiErrorBody>().error;
      expect(error.code).toBe(ERROR_CODES.FORBIDDEN);
      expect(error.message).toContain('Missing required permissions');
    }
  });

  it('creates a user once and replays the same response for a repeated idempotency key', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const payload = {
      email: 'idem.user@example.com',
      displayName: 'Idem User',
      password: 'StrongPass123',
    };
    const headers = { ...bearer(admin.accessToken), 'idempotency-key': 'create-user-1' };

    const firstRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers,
      payload,
    });
    expect(firstRes.statusCode).toBe(201);
    expect(header(firstRes, 'idempotency-replayed')).toBeUndefined();
    const created = firstRes.json<ApiEnvelope<UserView>>().data;
    expect(created).toMatchObject({
      email: 'idem.user@example.com',
      displayName: 'Idem User',
      status: 'ACTIVE',
      roles: ['user'],
    });

    const replayRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers,
      payload,
    });
    expect(replayRes.statusCode).toBe(201);
    expect(header(replayRes, 'idempotency-replayed')).toBe('true');
    expect(replayRes.json()).toEqual(firstRes.json());

    expect(await ctx.prisma.user.count({ where: { email: 'idem.user@example.com' } })).toBe(1);
    expect(
      await ctx.prisma.auditLog.count({ where: { action: 'user.create', resourceId: created.id } }),
    ).toBe(1);
    const queueKeys = await ctx.redis.keys('bull:mail:*');
    expect(queueKeys.length).toBeGreaterThan(0);

    const mismatchRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers,
      payload: { ...payload, displayName: 'Different Name' },
    });
    expect(mismatchRes.statusCode).toBe(409);
    expect(mismatchRes.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.IDEMPOTENCY_KEY_REUSED);
  });

  it('serves cached user detail reads and invalidates them on update', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const detailUrl = `/api/v1/users/${admin.user.id}`;

    const missRes = await ctx.app.inject({
      method: 'GET',
      url: detailUrl,
      headers: bearer(admin.accessToken),
    });
    expect(missRes.statusCode).toBe(200);
    expect(header(missRes, 'x-cache')).toBe('MISS');
    expect(missRes.json<ApiEnvelope<UserView>>().data.email).toBe(SEED_OPTIONS.adminEmail);

    const hitRes = await ctx.app.inject({
      method: 'GET',
      url: detailUrl,
      headers: bearer(admin.accessToken),
    });
    expect(hitRes.statusCode).toBe(200);
    expect(header(hitRes, 'x-cache')).toBe('HIT');
    expect(hitRes.json<ApiEnvelope<UserView>>().data).toEqual(
      missRes.json<ApiEnvelope<UserView>>().data,
    );

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: detailUrl,
      headers: bearer(admin.accessToken),
      payload: { displayName: 'Admin Renamed' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json<ApiEnvelope<UserView>>().data.displayName).toBe('Admin Renamed');

    const afterRes = await ctx.app.inject({
      method: 'GET',
      url: detailUrl,
      headers: bearer(admin.accessToken),
    });
    expect(afterRes.statusCode).toBe(200);
    expect(header(afterRes, 'x-cache')).toBe('MISS');
    expect(afterRes.json<ApiEnvelope<UserView>>().data.displayName).toBe('Admin Renamed');

    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'user.update', resourceId: admin.user.id },
    });
    expect(audit?.actorId).toBe(admin.user.id);

    const invalidIdRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/users/not-a-uuid',
      headers: bearer(admin.accessToken),
    });
    expect(invalidIdRes.statusCode).toBe(400);
    expect(invalidIdRes.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });

  it('applies role changes to an existing access token without re-login', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const demo = await loginAs(ctx.app, SEED_OPTIONS.userEmail, SEED_OPTIONS.userPassword);

    const before = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: bearer(demo.accessToken),
    });
    expect(before.statusCode).toBe(403);

    const promoteRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${demo.user.id}`,
      headers: bearer(admin.accessToken),
      payload: { roles: ['admin'] },
    });
    expect(promoteRes.statusCode).toBe(200);
    expect(promoteRes.json<ApiEnvelope<UserView>>().data.roles).toEqual(['admin']);

    const after = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: bearer(demo.accessToken),
    });
    expect(after.statusCode).toBe(200);
  });

  it('soft deletes a user and blocks further reads, logins and refreshes', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: bearer(admin.accessToken),
      payload: { email: 'victim@example.com', displayName: 'Victim', password: 'StrongPass123' },
    });
    expect(createRes.statusCode).toBe(201);
    const victim = createRes.json<ApiEnvelope<UserView>>().data;
    const victimSession = await loginAs(ctx.app, 'victim@example.com', 'StrongPass123');

    const warmRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/users/${victim.id}`,
      headers: bearer(admin.accessToken),
    });
    expect(header(warmRes, 'x-cache')).toBe('MISS');

    const deleteRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${victim.id}`,
      headers: bearer(admin.accessToken),
    });
    expect(deleteRes.statusCode).toBe(204);

    const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: victim.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.status).toBe('DISABLED');
    expect(
      await ctx.prisma.refreshToken.count({ where: { userId: victim.id, revokedAt: null } }),
    ).toBe(0);

    const detailAfter = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/users/${victim.id}`,
      headers: bearer(admin.accessToken),
    });
    expect(detailAfter.statusCode).toBe(404);
    expect(detailAfter.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.NOT_FOUND);

    const meAfter = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(victimSession.accessToken),
    });
    expect(meAfter.statusCode).toBe(401);
    expect(meAfter.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.INVALID_TOKEN);

    const loginAfter = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'victim@example.com', password: 'StrongPass123' },
    });
    expect(loginAfter.statusCode).toBe(401);
    expect(loginAfter.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.INVALID_CREDENTIALS);

    const refreshAfter = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: victimSession.refreshToken },
    });
    expect(refreshAfter.statusCode).toBe(401);
    expect(refreshAfter.json<ApiErrorBody>().error.code).toBe(
      ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    );

    const deleteAudit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'user.delete', resourceId: victim.id },
    });
    expect(deleteAudit?.actorId).toBe(admin.user.id);

    const selfDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${admin.user.id}`,
      headers: bearer(admin.accessToken),
    });
    expect(selfDelete.statusCode).toBe(409);
    expect(selfDelete.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.CANNOT_DELETE_SELF);
  });

  it('manages roles, protects system roles and rejects invalid or in-use changes', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const authHeaders = bearer(admin.accessToken);

    const catalogRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/roles/permissions',
      headers: authHeaders,
    });
    expect(catalogRes.statusCode).toBe(200);
    const catalog = catalogRes.json<ApiEnvelope<{ action: string }[]>>().data;
    expect(catalog.map((entry) => entry.action)).toContain('audit:read');

    const listRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: authHeaders,
    });
    expect(listRes.statusCode).toBe(200);
    const roles = listRes.json<ApiEnvelope<RoleView[]>>().data;
    const adminRole = roles.find((role) => role.name === 'admin');
    expect(adminRole?.isSystem).toBe(true);

    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: authHeaders,
      payload: {
        name: 'auditor',
        description: 'Reads audit logs',
        permissions: ['audit:read', 'users:read'],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const role = createRes.json<ApiEnvelope<RoleView>>().data;
    expect(role).toMatchObject({
      name: 'auditor',
      description: 'Reads audit logs',
      isSystem: false,
      permissions: ['audit:read', 'users:read'],
    });

    const duplicateRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: authHeaders,
      payload: { name: 'auditor', permissions: [] },
    });
    expect(duplicateRes.statusCode).toBe(409);
    expect(duplicateRes.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.CONFLICT);

    const unknownPermissionRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: authHeaders,
      payload: { name: 'broken', permissions: ['ghost:read'] },
    });
    expect(unknownPermissionRes.statusCode).toBe(400);
    expect(unknownPermissionRes.json<ApiErrorBody>().error).toBeDefined();
    expect(unknownPermissionRes.json<ApiErrorBody>().error.message).toContain(
      'Unknown permissions: ghost:read',
    );

    const updateRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/roles/${role.id}`,
      headers: authHeaders,
      payload: { description: 'Updated', permissions: ['audit:read'] },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json<ApiEnvelope<RoleView>>().data).toMatchObject({
      description: 'Updated',
      permissions: ['audit:read'],
    });

    const protectedPatch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/roles/${adminRole?.id ?? randomUuid()}`,
      headers: authHeaders,
      payload: { description: 'Nope' },
    });
    expect(protectedPatch.statusCode).toBe(409);
    expect(protectedPatch.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.SYSTEM_ROLE_PROTECTED);

    const protectedDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/roles/${adminRole?.id ?? randomUuid()}`,
      headers: authHeaders,
    });
    expect(protectedDelete.statusCode).toBe(409);
    expect(protectedDelete.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.SYSTEM_ROLE_PROTECTED);

    const holderRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: authHeaders,
      payload: {
        email: 'auditor@example.com',
        displayName: 'Auditor',
        password: 'StrongPass123',
        roles: ['auditor'],
      },
    });
    expect(holderRes.statusCode).toBe(201);

    const inUseDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/roles/${role.id}`,
      headers: authHeaders,
    });
    expect(inUseDelete.statusCode).toBe(409);
    expect(inUseDelete.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.ROLE_IN_USE);

    const tempCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: authHeaders,
      payload: { name: 'temp-role', permissions: [] },
    });
    expect(tempCreate.statusCode).toBe(201);
    const tempRole = tempCreate.json<ApiEnvelope<RoleView>>().data;
    const tempDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/roles/${tempRole.id}`,
      headers: authHeaders,
    });
    expect(tempDelete.statusCode).toBe(204);

    const missingDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/roles/${randomUuid()}`,
      headers: authHeaders,
    });
    expect(missingDelete.statusCode).toBe(404);
    expect(missingDelete.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('invalidates role holders when a custom role loses permissions', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const authHeaders = bearer(admin.accessToken);

    const roleRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: authHeaders,
      payload: { name: 'auditor', permissions: ['audit:read'] },
    });
    expect(roleRes.statusCode).toBe(201);
    const role = roleRes.json<ApiEnvelope<RoleView>>().data;

    const holderRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: authHeaders,
      payload: {
        email: 'auditor@example.com',
        displayName: 'Auditor',
        password: 'StrongPass123',
        roles: ['auditor'],
      },
    });
    expect(holderRes.statusCode).toBe(201);

    const holder = await loginAs(ctx.app, 'auditor@example.com', 'StrongPass123');
    const allowed = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: bearer(holder.accessToken),
    });
    expect(allowed.statusCode).toBe(200);

    const denied = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: bearer(holder.accessToken),
    });
    expect(denied.statusCode).toBe(403);

    const updateRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/roles/${role.id}`,
      headers: authHeaders,
      payload: { permissions: [] },
    });
    expect(updateRes.statusCode).toBe(200);

    const afterUpdate = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: bearer(holder.accessToken),
    });
    expect(afterUpdate.statusCode).toBe(403);
    expect(afterUpdate.json<ApiErrorBody>().error.message).toContain('audit:read');
  });

  it('lists audit logs with filters and pagination metadata', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);

    const auditRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=auth.login&limit=5',
      headers: bearer(admin.accessToken),
    });
    expect(auditRes.statusCode).toBe(200);
    const body = auditRes.json<
      ApiEnvelope<AuditLogView[]> & {
        meta: { page: number; limit: number; total: number; totalPages: number };
      }
    >();
    expect(body.meta).toMatchObject({ page: 1, limit: 5 });
    expect(body.meta.total).toBeGreaterThanOrEqual(1);
    expect(body.data.length).toBeGreaterThanOrEqual(1);
    expect(body.data.every((entry) => entry.action === 'auth.login')).toBe(true);
    expect(body.data.every((entry) => entry.actorId === admin.user.id)).toBe(true);
    expect(body.data[0]?.requestId).toBeTruthy();
  });
});
