import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APP_VERSION } from '@/common/constants';
import { ERROR_CODES } from '@/common/errors/error-codes';

import { createE2EContext, type E2EContext } from '@test/helpers/app';
import { header, type ApiErrorBody } from '@test/helpers/http';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let ctx: E2EContext;

beforeAll(async () => {
  ctx = await createE2EContext();
});

afterAll(async () => {
  await ctx.close();
});

describe('Platform endpoints (e2e)', () => {
  it('serves raw liveness and readiness payloads outside the API prefix', async () => {
    const liveRes = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(liveRes.statusCode).toBe(200);
    const live = liveRes.json<{
      status: string;
      version: string;
      uptimeSeconds: number;
      timestamp: string;
    }>();
    expect(live).toMatchObject({ status: 'ok', version: APP_VERSION });
    expect(typeof live.uptimeSeconds).toBe('number');
    expect(Number.isNaN(Date.parse(live.timestamp))).toBe(false);
    expect(live).not.toHaveProperty('data');
    expect(header(liveRes, 'x-request-id')).toBeDefined();

    const readyRes = await ctx.app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json()).toEqual({
      status: 'ok',
      checks: { database: 'up', redis: 'up' },
    });
  });

  it('exposes Prometheus metrics including HTTP request counters', async () => {
    await ctx.app.inject({ method: 'GET', url: '/health' });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    const metricsRes = await ctx.app.inject({ method: 'GET', url: '/metrics' });
    expect(metricsRes.statusCode).toBe(200);
    expect(header(metricsRes, 'content-type')).toContain('text/plain');
    expect(metricsRes.body).toContain('app_info{name="base-be"');
    expect(metricsRes.body).toContain('http_requests_total');
    expect(metricsRes.body).toContain('http_request_duration_seconds');
    expect(metricsRes.body).toContain('process_resident_memory_bytes');
  });

  it('exposes Swagger UI and the OpenAPI document', async () => {
    const uiRes = await ctx.app.inject({ method: 'GET', url: '/docs' });
    expect(uiRes.statusCode).toBe(200);
    expect(header(uiRes, 'content-type')).toContain('text/html');

    const jsonRes = await ctx.app.inject({ method: 'GET', url: '/docs-json' });
    expect(jsonRes.statusCode).toBe(200);
    const document = jsonRes.json<{ openapi: string; paths: Record<string, unknown> }>();
    expect(document.openapi.startsWith('3.')).toBe(true);
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/auth/login',
        '/api/v1/users',
        '/api/v1/roles',
        '/api/v1/audit-logs',
      ]),
    );
  });

  it('returns an error envelope for unknown routes', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/does-not-exist',
      headers: { 'x-request-id': 'missing-route-1' },
    });
    expect(response.statusCode).toBe(404);
    expect(header(response, 'x-request-id')).toBe('missing-route-1');
    const body = response.json<ApiErrorBody>().error;
    expect(body).toMatchObject({
      code: ERROR_CODES.NOT_FOUND,
      message: 'Route not found',
      requestId: 'missing-route-1',
    });
  });

  it('maps malformed JSON and unsupported media types to the error envelope', async () => {
    const badJson = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json', 'x-request-id': 'bad-json-1' },
      payload: '{"email":',
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json<ApiErrorBody>().error).toMatchObject({
      code: ERROR_CODES.BAD_REQUEST,
      message: 'Bad request',
      requestId: 'bad-json-1',
    });

    const unsupported = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/xml', 'x-request-id': 'xml-body-1' },
      payload: '<login/>',
    });
    expect(unsupported.statusCode).toBe(415);
    expect(unsupported.json<ApiErrorBody>().error).toMatchObject({
      code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      requestId: 'xml-body-1',
    });
  });

  it('generates a fresh request id when the header is missing or invalid', async () => {
    const missing = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(header(missing, 'x-request-id')).toMatch(UUID_PATTERN);

    const invalid = await ctx.app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'invalid id with spaces' },
    });
    const generated = header(invalid, 'x-request-id');
    expect(generated).toMatch(UUID_PATTERN);
    expect(generated).not.toBe('invalid id with spaces');
  });
});
