import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';

import { createE2EContext, type E2EContext } from '@test/helpers/app';
import { resetAndSeedDatabase, SEED_OPTIONS } from '@test/helpers/database';
import { bearer, header, loginAs, type ApiErrorBody } from '@test/helpers/http';

let ctx: E2EContext;

beforeAll(async () => {
  ctx = await createE2EContext({
    RATE_LIMIT_MAX: '2',
    RATE_LIMIT_WINDOW_SEC: '60',
    RATE_LIMIT_AUTH_MAX: '2',
    RATE_LIMIT_AUTH_WINDOW_SEC: '60',
  });
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await resetAndSeedDatabase(ctx.prisma);
  await ctx.redis.flushall();
});

function attemptLogin() {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: SEED_OPTIONS.adminEmail, password: SEED_OPTIONS.adminPassword },
  });
}

describe('Rate limiting (e2e)', () => {
  it('returns 429 with Retry-After once the auth bucket is exhausted and resets after the window store is cleared', async () => {
    const first = await attemptLogin();
    expect(first.statusCode).toBe(200);
    expect(header(first, 'x-ratelimit-limit')).toBe('2');
    expect(header(first, 'x-ratelimit-remaining')).toBe('1');
    expect(header(first, 'x-ratelimit-reset')).toBeDefined();

    const second = await attemptLogin();
    expect(second.statusCode).toBe(200);
    expect(header(second, 'x-ratelimit-remaining')).toBe('0');

    const third = await attemptLogin();
    expect(third.statusCode).toBe(429);
    expect(header(third, 'x-ratelimit-remaining')).toBe('0');
    expect(header(third, 'x-ratelimit-limit')).toBe('2');
    const retryAfter = Number(header(third, 'retry-after'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    const error = third.json<ApiErrorBody>().error;
    expect(error).toMatchObject({
      code: ERROR_CODES.RATE_LIMITED,
      message: 'Rate limit exceeded',
    });
    expect(error.requestId).toBe(header(third, 'x-request-id'));

    await ctx.redis.flushall();
    const afterReset = await attemptLogin();
    expect(afterReset.statusCode).toBe(200);
  });

  it('keys the default bucket per authenticated user and skips health checks', async () => {
    const admin = await loginAs(ctx.app, SEED_OPTIONS.adminEmail, SEED_OPTIONS.adminPassword);
    const listUsers = () =>
      ctx.app.inject({
        method: 'GET',
        url: '/api/v1/users',
        headers: bearer(admin.accessToken),
      });

    const first = await listUsers();
    expect(first.statusCode).toBe(200);
    expect(header(first, 'x-ratelimit-limit')).toBe('2');
    expect(header(first, 'x-ratelimit-remaining')).toBe('1');

    const second = await listUsers();
    expect(second.statusCode).toBe(200);
    expect(header(second, 'x-ratelimit-remaining')).toBe('0');

    const third = await listUsers();
    expect(third.statusCode).toBe(429);
    expect(third.json<ApiErrorBody>().error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(Number(header(third, 'retry-after'))).toBeGreaterThanOrEqual(1);

    const health = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
  });
});
