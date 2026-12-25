import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { API_PREFIX } from '@/common/constants';
import { AppError } from '@/common/errors/app-error';
import { APP_ENV, type AppEnv } from '@/config/env';

import { RateLimitService, type RateLimitRule } from './rate-limit.service';
import { SKIP_RATE_LIMIT_KEY } from './skip-rate-limit.decorator';

import type { FastifyReply, FastifyRequest } from 'fastify';

const AUTH_ROUTE_PREFIX = `/${API_PREFIX}/auth`;

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly rateLimit: RateLimitService,
    private readonly reflector: Reflector,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const path = request.url.split('?')[0] ?? '';
    const isAuthRoute = path.startsWith(AUTH_ROUTE_PREFIX);
    const rule = this.ruleFor(isAuthRoute);
    const identifier = request.user?.id ?? request.ip;
    const key = this.rateLimit.key(isAuthRoute ? 'auth' : 'default', identifier);
    const result = await this.rateLimit.consume(key, rule);

    reply
      .header('X-RateLimit-Limit', String(rule.limit))
      .header('X-RateLimit-Remaining', String(result.remaining))
      .header('X-RateLimit-Reset', String(Math.ceil(result.retryAfterMs / 1000)));

    if (!result.allowed) {
      throw AppError.tooManyRequests(result.retryAfterMs / 1000, 'Rate limit exceeded');
    }
    return true;
  }

  private ruleFor(isAuthRoute: boolean): RateLimitRule {
    return isAuthRoute
      ? {
          limit: this.env.RATE_LIMIT_AUTH_MAX,
          windowMs: this.env.RATE_LIMIT_AUTH_WINDOW_SEC * 1000,
        }
      : { limit: this.env.RATE_LIMIT_MAX, windowMs: this.env.RATE_LIMIT_WINDOW_SEC * 1000 };
  }
}
