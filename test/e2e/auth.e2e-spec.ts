import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import { randomUuid, sha256Hex } from '@/common/helpers/crypto.helper';
import { TokenService } from '@/modules/auth';
import type { AuthResult, MeView } from '@/modules/auth';
import type { UserView } from '@/modules/users';

import { createE2EContext, type E2EContext } from '@test/helpers/app';
import { resetAndSeedDatabase, SEED_OPTIONS } from '@test/helpers/database';
import { bearer, header, loginAs, type ApiEnvelope, type ApiErrorBody } from '@test/helpers/http';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

describe('Auth flow (e2e)', () => {
  it('logs in, reads the profile, rotates refresh tokens and detects reuse', async () => {
    const loginRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'user-agent': 'e2e-suite' },
      payload: { email: SEED_OPTIONS.adminEmail, password: SEED_OPTIONS.adminPassword },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(header(loginRes, 'x-ratelimit-limit')).toBeDefined();
    expect(header(loginRes, 'x-ratelimit-remaining')).toBeDefined();
    expect(header(loginRes, 'x-ratelimit-reset')).toBeDefined();
    const login = loginRes.json<ApiEnvelope<AuthResult>>().data;
    expect(login.tokenType).toBe('Bearer');
    expect(login.user).toMatchObject({ email: SEED_OPTIONS.adminEmail, roles: ['admin'] });
    expect(login.accessToken).not.toBe(login.refreshToken);

    const stored = await ctx.prisma.refreshToken.findFirstOrThrow({
      where: { userId: login.user.id },
    });
    expect(stored.tokenHash).toBe(sha256Hex(login.refreshToken));
    expect(stored.tokenHash).not.toBe(login.refreshToken);
    expect(stored.userAgent).toBe('e2e-suite');
    expect(stored.revokedAt).toBeNull();

    const meRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(login.accessToken),
    });
    expect(meRes.statusCode).toBe(200);
    const me = meRes.json<ApiEnvelope<MeView>>().data;
    expect(me.email).toBe(SEED_OPTIONS.adminEmail);
    expect(me.roles).toEqual(['admin']);
    expect(me.permissions).toEqual(
      expect.arrayContaining([
        'files:read',
        'files:write',
        'files:delete',
        'users:read',
        'users:write',
        'users:delete',
        'roles:read',
        'roles:write',
        'audit:read',
      ]),
    );

    const loginAudit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'auth.login', actorId: login.user.id },
    });
    expect(loginAudit).not.toBeNull();

    const refreshRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: login.refreshToken },
    });
    expect(refreshRes.statusCode).toBe(200);
    const refreshed = refreshRes.json<ApiEnvelope<AuthResult>>().data;
    expect(refreshed.refreshToken).not.toBe(login.refreshToken);
    expect(refreshed.accessToken).not.toBe(login.accessToken);
    expect(refreshed.user.id).toBe(login.user.id);

    const reuseRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: login.refreshToken },
    });
    expect(reuseRes.statusCode).toBe(401);
    expect(reuseRes.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED);

    const reuseAudit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'auth.refresh_reuse', resourceId: stored.familyId },
    });
    expect(reuseAudit).not.toBeNull();
    const family = await ctx.prisma.refreshToken.findMany({
      where: { familyId: stored.familyId },
    });
    expect(family.length).toBeGreaterThanOrEqual(2);
    expect(family.every((token) => token.revokedAt !== null)).toBe(true);

    const childRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: refreshed.refreshToken },
    });
    expect(childRes.statusCode).toBe(401);
    expect(childRes.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED);
  });

  it('logs out a single session and then every session with logout-all', async () => {
    const first = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const second = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);

    const emptyLogout = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: {},
    });
    expect(emptyLogout.statusCode).toBe(204);

    const logoutRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: { refreshToken: first.refreshToken },
    });
    expect(logoutRes.statusCode).toBe(204);

    const revokedRefresh = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: first.refreshToken },
    });
    expect(revokedRefresh.statusCode).toBe(401);
    expect(revokedRefresh.json<ApiErrorBody>().error.code).toBe(
      ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    );

    const stillValid = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: second.refreshToken },
    });
    expect(stillValid.statusCode).toBe(200);
    const rotated = stillValid.json<ApiEnvelope<AuthResult>>().data;

    const logoutAllRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout-all',
      headers: bearer(first.accessToken),
    });
    expect(logoutAllRes.statusCode).toBe(204);

    const afterLogoutAll = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rotated.refreshToken },
    });
    expect(afterLogoutAll.statusCode).toBe(401);
    expect(afterLogoutAll.json<ApiErrorBody>().error.code).toBe(
      ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
    );
    const remaining = await ctx.prisma.refreshToken.count({
      where: { userId: first.user.id, revokedAt: null },
    });
    expect(remaining).toBe(0);
    const logoutAudit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'auth.logout_all', actorId: first.user.id },
    });
    expect(logoutAudit).not.toBeNull();
  });

  it('rejects bad credentials, missing tokens, invalid tokens and unknown refresh tokens', async () => {
    const wrongPassword = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: SEED_OPTIONS.adminEmail, password: 'WrongPassword1' },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.INVALID_CREDENTIALS);

    const unknownEmail = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'nobody@example.com', password: 'WrongPassword1' },
    });
    expect(unknownEmail.statusCode).toBe(401);
    expect(unknownEmail.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.INVALID_CREDENTIALS);

    const missingToken = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(missingToken.statusCode).toBe(401);
    const missingBody = missingToken.json<ApiErrorBody>().error;
    expect(missingBody.code).toBe(ERROR_CODES.UNAUTHORIZED);
    const generatedId = header(missingToken, 'x-request-id');
    expect(generatedId).toMatch(UUID_PATTERN);
    expect(missingBody.requestId).toBe(generatedId);

    const invalidToken = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer('not-a-jwt'),
    });
    expect(invalidToken.statusCode).toBe(401);
    expect(invalidToken.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.INVALID_TOKEN);

    const tokens = ctx.app.get(TokenService);
    const ghost = await tokens.signAccessToken({
      id: randomUuid(),
      email: 'ghost@example.com',
      roles: ['user'],
    });
    const ghostRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(ghost.accessToken),
    });
    expect(ghostRes.statusCode).toBe(401);
    expect(ghostRes.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.INVALID_TOKEN);

    const unknownRefresh = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: 'unknown-refresh-token' },
    });
    expect(unknownRefresh.statusCode).toBe(401);
    expect(unknownRefresh.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.INVALID_REFRESH_TOKEN);
  });

  it('maps validation failures into the error envelope with request id', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'not-an-email' },
    });
    expect(response.statusCode).toBe(400);
    const body = response.json<ApiErrorBody>().error;
    expect(body.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(body.message).toBe('Validation failed');
    expect(body.requestId).toBe(header(response, 'x-request-id'));
    const issues = body.details as { path: string; code: string; message: string }[];
    expect(Array.isArray(issues)).toBe(true);
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['email', 'password']),
    );
  });

  it('echoes a valid request id and persists it on audit log rows', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'x-request-id': 'e2e-login-request-1' },
      payload: { email: SEED_OPTIONS.adminEmail, password: SEED_OPTIONS.adminPassword },
    });
    expect(response.statusCode).toBe(200);
    expect(header(response, 'x-request-id')).toBe('e2e-login-request-1');
    const login = response.json<ApiEnvelope<AuthResult>>().data;

    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'auth.login', requestId: 'e2e-login-request-1' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.actorId).toBe(login.user.id);
    expect(audit?.userAgent).toBeNull();
  });

  it('blocks disabled accounts on access, login and refresh and restores after re-enable', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const demo = await loginAs(ctx.app, SEED_OPTIONS.userEmail, SEED_OPTIONS.userPassword);

    const before = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(demo.accessToken),
    });
    expect(before.statusCode).toBe(200);

    const disableRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${demo.user.id}`,
      headers: bearer(admin.accessToken),
      payload: { status: 'DISABLED' },
    });
    expect(disableRes.statusCode).toBe(200);
    expect(disableRes.json<ApiEnvelope<UserView>>().data.status).toBe('DISABLED');

    const meDisabled = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(demo.accessToken),
    });
    expect(meDisabled.statusCode).toBe(403);
    expect(meDisabled.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.ACCOUNT_DISABLED);

    const loginDisabled = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: SEED_OPTIONS.userEmail, password: SEED_OPTIONS.userPassword },
    });
    expect(loginDisabled.statusCode).toBe(403);
    expect(loginDisabled.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.ACCOUNT_DISABLED);

    const refreshDisabled = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: demo.refreshToken },
    });
    expect(refreshDisabled.statusCode).toBe(403);
    expect(refreshDisabled.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.ACCOUNT_DISABLED);

    const enableRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${demo.user.id}`,
      headers: bearer(admin.accessToken),
      payload: { status: 'ACTIVE' },
    });
    expect(enableRes.statusCode).toBe(200);
    expect(enableRes.json<ApiEnvelope<UserView>>().data.status).toBe('ACTIVE');

    const meEnabled = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(demo.accessToken),
    });
    expect(meEnabled.statusCode).toBe(200);

    const loginEnabled = await loginAs(ctx.app, SEED_OPTIONS.userEmail, SEED_OPTIONS.userPassword);
    expect(loginEnabled.user.email).toBe(SEED_OPTIONS.userEmail);
  });
});
