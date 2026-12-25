import { describe, expect, it, vi } from 'vitest';

import { PermissionsGuard } from './permissions.guard';

import type { AccessControlService } from '../roles';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';

function createContext(required: string[] | undefined, request: { user?: unknown }) {
  const reflector = {
    getAllAndOverride: vi.fn().mockReturnValue(required),
  } as unknown as Reflector;
  const accessControl = { getUserPermissions: vi.fn() };
  const guard = new PermissionsGuard(reflector, accessControl as unknown as AccessControlService);
  const context = {
    getHandler: () => () => {},
    getClass: () => class TestController {},
    switchToHttp: () => ({
      getRequest: () => request as unknown as FastifyRequest,
    }),
  } as unknown as ExecutionContext;
  return { guard, context, accessControl };
}

describe('PermissionsGuard', () => {
  it('allows routes without required permissions', async () => {
    const { guard, context, accessControl } = createContext(undefined, {});

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accessControl.getUserPermissions).not.toHaveBeenCalled();
  });

  it('allows routes with an empty permission list', async () => {
    const { guard, context } = createContext([], {});

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('requires an authenticated user when permissions are declared', async () => {
    const { guard, context } = createContext(['users:read'], {});

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('grants access when every permission is present', async () => {
    const request = { user: { id: 'user-1', email: 'u@example.com', roles: ['admin'] } };
    const { guard, context, accessControl } = createContext(['users:read', 'audit:read'], request);
    accessControl.getUserPermissions.mockResolvedValue(['audit:read', 'users:read']);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accessControl.getUserPermissions).toHaveBeenCalledWith('user-1');
  });

  it('forbids when any permission is missing', async () => {
    const request = { user: { id: 'user-1', email: 'u@example.com', roles: ['user'] } };
    const { guard, context, accessControl } = createContext(['files:read', 'users:read'], request);
    accessControl.getUserPermissions.mockResolvedValue(['files:read']);

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Missing required permissions: users:read',
    });
  });
});
