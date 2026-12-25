import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { REQUIRE_PERMISSIONS_KEY } from '@/common/decorators/require-permissions.decorator';
import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';

import { AccessControlService } from '../roles';

import type { FastifyRequest } from 'fastify';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accessControl: AccessControlService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required =
      this.reflector.getAllAndOverride<string[] | undefined>(REQUIRE_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (required.length === 0) {
      return true;
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const user = request.user;
    if (user === undefined) {
      throw AppError.unauthorized(ERROR_CODES.UNAUTHORIZED, 'Authentication required');
    }
    const granted = await this.accessControl.getUserPermissions(user.id);
    const missing = required.filter((permission) => !granted.includes(permission));
    if (missing.length > 0) {
      throw AppError.forbidden(`Missing required permissions: ${missing.join(', ')}`);
    }
    return true;
  }
}
