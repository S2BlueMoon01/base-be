import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator';
import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { requestContext } from '@/common/helpers/request-context';

import { AccessControlService } from '../roles';
import { BEARER_PATTERN } from './auth.constants';
import { TokenService } from './token.service';

import type { FastifyRequest } from 'fastify';

const HTTP_STATUS_FORBIDDEN = 403;

export function extractBearerToken(header: string | undefined): string | undefined {
  if (typeof header !== 'string') {
    return undefined;
  }
  const match = BEARER_PATTERN.exec(header.trim());
  return match?.[1];
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly accessControl: AccessControlService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const authorization = extractBearerToken(request.headers.authorization);
    if (isPublic) {
      if (authorization !== undefined) {
        await this.attachIfValid(request, authorization);
      }
      return true;
    }
    if (authorization === undefined) {
      throw AppError.unauthorized(ERROR_CODES.UNAUTHORIZED, 'Authentication required');
    }
    await this.attachUser(request, authorization);
    return true;
  }

  private async attachIfValid(request: FastifyRequest, authorization: string): Promise<void> {
    try {
      await this.attachUser(request, authorization);
    } catch {
      // Public endpoints ignore invalid credentials and continue as anonymous.
    }
  }

  private async attachUser(request: FastifyRequest, token: string): Promise<void> {
    const payload = await this.tokens.verifyAccessToken(token);
    const snapshot = await this.accessControl.getAccessSnapshot(payload.sub);
    if (snapshot === null) {
      throw AppError.unauthorized(ERROR_CODES.INVALID_TOKEN, 'Invalid access token');
    }
    if (!snapshot.active) {
      throw new AppError(
        HTTP_STATUS_FORBIDDEN,
        ERROR_CODES.ACCOUNT_DISABLED,
        'Account is disabled',
      );
    }
    request.user = { id: payload.sub, email: payload.email, roles: snapshot.roles };
    requestContext.setUser(payload.sub);
  }
}
