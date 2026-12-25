import { randomUUID } from 'node:crypto';

import fastifyHelmet from '@fastify/helmet';
import fastifyMultipart from '@fastify/multipart';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { cleanupOpenApiDoc } from 'nestjs-zod';

import { AppModule } from '@/app.module';
import {
  API_PREFIX,
  APP_DESCRIPTION,
  APP_NAME,
  APP_VERSION,
  CACHE_STATUS_HEADER,
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  REQUEST_ID_HEADER,
} from '@/common/constants';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { mapError } from '@/common/filters/error-mapper';
import { requestContext } from '@/common/helpers/request-context';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import type { AppEnv } from '@/config/env';
import { NEST_LOGGER } from '@/infra/logger/logger';
import { MetricsService } from '@/infra/metrics/metrics.service';

import type { NestApplicationOptions } from '@nestjs/common';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const HTTP_STATUS_NOT_FOUND = 404;
const RATE_LIMIT_HEADERS = ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'];

function resolveRequestId(request: { headers: Record<string, unknown> }): string {
  const raw = request.headers[REQUEST_ID_HEADER];
  const candidate: unknown = Array.isArray(raw) ? (raw as unknown[])[0] : raw;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (REQUEST_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

function registerLifecycleHooks(
  fastify: FastifyInstance,
  logger: AppLogger,
  metrics: MetricsService,
): void {
  const startedAt = new WeakMap<object, number>();
  fastify.addHook('onRequest', (request, reply, done) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    startedAt.set(request, Date.now());
    const userAgent = request.headers['user-agent'];
    requestContext.run(
      {
        requestId: request.id,
        startedAt: Date.now(),
        ip: request.ip,
        ...(typeof userAgent === 'string' ? { userAgent } : {}),
      },
      () => {
        done();
      },
    );
  });
  fastify.addHook('onResponse', (request, reply, done) => {
    const started = startedAt.get(request) ?? Date.now();
    const durationMs = Math.max(0, Date.now() - started);
    const route = request.routeOptions.url ?? '(unmatched)';
    metrics.observeHttpRequest({
      method: request.method,
      route,
      statusCode: reply.statusCode,
      durationSeconds: durationMs / 1000,
    });
    logger.info(
      {
        requestId: request.id,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        durationMs,
      },
      'request completed',
    );
    done();
  });
}

function registerErrorHandlers(fastify: FastifyInstance, logger: AppLogger): void {
  fastify.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    reply.status(HTTP_STATUS_NOT_FOUND).send({
      error: {
        code: ERROR_CODES.NOT_FOUND,
        message: 'Route not found',
        requestId: request.id,
      },
    });
  });
  fastify.setErrorHandler((error: unknown, request: FastifyRequest, reply: FastifyReply) => {
    const mapped = mapError(error);
    const logMeta = {
      requestId: request.id,
      method: request.method,
      url: request.url,
      status: mapped.status,
      code: mapped.code,
      err: error instanceof Error ? error.message : String(error),
    };
    if (mapped.logLevel === 'error') {
      logger.error(logMeta, 'request failed');
    } else {
      logger.warn(logMeta, 'request rejected');
    }
    if (reply.sent) {
      return;
    }
    for (const [name, value] of Object.entries(mapped.headers ?? {})) {
      reply.header(name, value);
    }
    reply.status(mapped.status).send({
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.details === undefined ? {} : { details: mapped.details }),
        requestId: request.id,
      },
    });
  });
}

function setupSwagger(app: NestFastifyApplication, env: AppEnv): void {
  if (!env.SWAGGER_ENABLED) {
    return;
  }
  const config = new DocumentBuilder()
    .setTitle(`${APP_NAME} API`)
    .setDescription(APP_DESCRIPTION)
    .setVersion(APP_VERSION)
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    .build();
  const document = cleanupOpenApiDoc(SwaggerModule.createDocument(app, config));
  SwaggerModule.setup('docs', app, document, {
    swaggerOptions: { persistAuthorization: true },
  });
}

export async function createApp(env: AppEnv): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    trustProxy: env.TRUST_PROXY,
    genReqId: (request: unknown) =>
      resolveRequestId(request as { headers: Record<string, unknown> }),
  });
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest options are plain objects at runtime
  const appOptions: NestApplicationOptions = { logger: false };
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, appOptions);
  app.useLogger(app.get(NEST_LOGGER));
  const logger = app.get<AppLogger>(APP_LOGGER);
  const metrics = app.get(MetricsService);

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: [`'self'`],
        scriptSrc: [`'self'`, `'unsafe-inline'`],
        styleSrc: [`'self'`, `'unsafe-inline'`],
        imgSrc: [`'self'`, 'data:'],
        connectSrc: [`'self'`],
      },
    },
  });
  await app.register(fastifyMultipart, {
    limits: { fileSize: env.MAX_UPLOAD_BYTES, files: 1 },
  });
  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', REQUEST_ID_HEADER, IDEMPOTENCY_HEADER],
    exposedHeaders: [
      REQUEST_ID_HEADER,
      IDEMPOTENCY_REPLAYED_HEADER,
      CACHE_STATUS_HEADER,
      ...RATE_LIMIT_HEADERS,
    ],
  });
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health', 'health/ready', 'metrics'] });
  setupSwagger(app, env);
  app.enableShutdownHooks();

  const fastify = app.getHttpAdapter().getInstance();
  registerLifecycleHooks(fastify, logger, metrics);

  await app.init();
  registerErrorHandlers(fastify, logger);
  return app;
}
