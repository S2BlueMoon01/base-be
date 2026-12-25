import { describe, expect, it } from 'vitest';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';

import { makeTestEnv } from '@test/helpers/test-env';

import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

import type { FastifyReply } from 'fastify';

function createReply() {
  const reply = {
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    header(name: string, value: string) {
      reply.headers[name] = value;
      return reply;
    },
    send(payload: unknown) {
      reply.body = payload;
      return reply;
    },
  };
  return reply;
}

describe('MetricsService', () => {
  it('renders default process metrics and application info', async () => {
    const metrics = new MetricsService();

    const output = await metrics.render();

    expect(output).toContain('app_info{name="base-be",version="0.1.0"} 1');
    expect(output).toContain('process_cpu_user_seconds_total');
    expect(metrics.contentType()).toContain('text/plain');
  });

  it('counts and times observed http requests per route and status', async () => {
    const metrics = new MetricsService();

    metrics.observeHttpRequest({
      method: 'GET',
      route: '/api/v1/users',
      statusCode: 200,
      durationSeconds: 0.02,
    });
    metrics.observeHttpRequest({
      method: 'GET',
      route: '/api/v1/users',
      statusCode: 200,
      durationSeconds: 0.04,
    });

    const output = await metrics.render();
    expect(output).toContain(
      'http_requests_total{method="GET",route="/api/v1/users",status_code="200"} 2',
    );
    expect(output).toContain(
      'http_request_duration_seconds_sum{method="GET",route="/api/v1/users",status_code="200"} 0.06',
    );
  });
});

describe('MetricsController', () => {
  it('serves prometheus text when no metrics token is configured', async () => {
    const controller = new MetricsController(new MetricsService(), makeTestEnv());
    const reply = createReply();

    await controller.getMetrics(undefined, reply as unknown as FastifyReply);

    expect(reply.headers['Content-Type']).toContain('text/plain');
    expect(String(reply.body)).toContain('http_requests_total');
  });

  it('requires a matching bearer token when METRICS_TOKEN is configured', async () => {
    const env = makeTestEnv({ METRICS_TOKEN: 'metrics-secret-token' });
    const controller = new MetricsController(new MetricsService(), env);
    const reply = createReply();

    await expect(
      controller.getMetrics(undefined, reply as unknown as FastifyReply),
    ).rejects.toMatchObject({ status: 401, code: ERROR_CODES.UNAUTHORIZED });
    await expect(
      controller.getMetrics('Bearer wrong-token', reply as unknown as FastifyReply),
    ).rejects.toBeInstanceOf(AppError);
    await expect(
      controller.getMetrics('Token metrics-secret-token', reply as unknown as FastifyReply),
    ).rejects.toMatchObject({ status: 401 });

    await controller.getMetrics('Bearer metrics-secret-token', reply as unknown as FastifyReply);
    expect(String(reply.body)).toContain('app_info');
  });
});
