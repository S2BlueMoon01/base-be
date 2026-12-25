import { Controller, Get, Headers, Inject, Res } from '@nestjs/common';

import { Public } from '@/common/decorators/public.decorator';
import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { timingSafeEqual } from '@/common/helpers/crypto.helper';
import { APP_ENV, type AppEnv } from '@/config/env';
import { SkipRateLimit } from '@/infra/rate-limit/skip-rate-limit.decorator';

import { MetricsService } from './metrics.service';

import type { FastifyReply } from 'fastify';

const BEARER_PREFIX = 'Bearer ';

@Controller()
@Public()
@SkipRateLimit()
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  @Get('metrics')
  async getMetrics(
    @Headers('authorization') authorization: string | undefined,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    this.assertAuthorized(authorization);
    const body = await this.metrics.render();
    reply.header('Content-Type', this.metrics.contentType()).send(body);
  }

  private assertAuthorized(authorization: string | undefined): void {
    const expected = this.env.METRICS_TOKEN;
    if (expected === undefined) {
      return;
    }
    const token =
      authorization?.startsWith(BEARER_PREFIX) === true
        ? authorization.slice(BEARER_PREFIX.length)
        : (authorization ?? '');
    if (token === '' || !timingSafeEqual(token, expected)) {
      throw AppError.unauthorized(ERROR_CODES.UNAUTHORIZED, 'Invalid metrics token');
    }
  }
}
