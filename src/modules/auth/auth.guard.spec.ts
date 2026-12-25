import { describe, expect, it, vi } from 'vitest';

import { requestContext } from '@/common/helpers/request-context';

import { extractBearerToken, AuthGuard } from './auth.guard';

import type { AccessControlService } from '../roles';
import type { TokenService } from './token.service';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';

interface FakeRequest {
  headers: { authorization?: string };
  user?: unknown;
}

function createContext(request: FakeRequest, isPublic: boolean) {
  const reflector = {
    getAllAndOverride: vi.fn().mockReturnValue(isPublic),
  } as unknown as Reflector;
  const tokens = {
    verifyAccessToken: vi.fn().mockResolvedValue({
      sub: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
      typ: 'access',
    }),
  };
  const accessControl = {
    getAccessSnapshot: vi
      .fn()
      .mockResolvedValue({ roles: ['user'], permissions: [], active: true }),
  };
  const guard = new AuthGuard(
    reflector,
    tokens as unknown as TokenService,
    accessControl as unknown as AccessControlService,
  );
  const context = {
    getHandler: () => () => {},
    getClass: () => class TestController {},
    switchToHttp: () => ({
      getRequest: () => request as unknown as FastifyRequest,
    }),
  } as unknown as ExecutionContext;
  return { guard, context, tokens, accessControl };
}

describe('extractBearerToken', () => {
  it('parses well-formed Bearer headers case-insensitively', () => {
    expect(extractBearerToken('Bearer abc.def')).toBe('abc.def');
    expect(extractBearerToken('  bearer abc ')).toBe('abc');
    expect(extractBearerToken('Basic abc')).toBeUndefined();
    expect(extractBearerToken('Bearer ')).toBeUndefined();
    const missing: unknown = undefined;
    expect(extractBearerToken(missing as string | undefined)).toBeUndefined();
  });
});

describe('AuthGuard', () => {
  it('allows public routes without a token', async () => {
    const { guard, context, tokens } = createContext({ headers: {} }, true);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(tokens.verifyAccessToken).not.toHaveBeenCalled();
  });

  it('attaches a user on public routes when a valid token is present', async () => {
    const request: FakeRequest = { headers: { authorization: 'Bearer token-1' } };
    const { guard, context } = createContext(request, true);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      id: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
    });
  });

  it('ignores invalid tokens on public routes', async () => {
    const request: FakeRequest = { headers: { authorization: 'Bearer bad' } };
    const { guard, context, tokens } = createContext(request, true);
    tokens.verifyAccessToken.mockRejectedValue(new Error('invalid'));

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toBeUndefined();
  });

  it('rejects protected routes without a Bearer token', async () => {
    const { guard, context } = createContext({ headers: {} }, false);

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('populates the request user and request context on success', async () => {
    const request: FakeRequest = { headers: { authorization: 'Bearer token-1' } };
    const { guard, context, tokens } = createContext(request, false);
    const setUser = vi.spyOn(requestContext, 'setUser');

    await requestContext.run({ requestId: 'req-1', startedAt: 0 }, async () => {
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(requestContext.get()?.userId).toBe('user-1');
    });

    expect(tokens.verifyAccessToken).toHaveBeenCalledWith('token-1');
    expect(setUser).toHaveBeenCalledWith('user-1');
    setUser.mockRestore();
  });

  it('rejects tokens for missing or disabled users', async () => {
    const request: FakeRequest = { headers: { authorization: 'Bearer token-1' } };
    const { guard, context, accessControl } = createContext(request, false);

    accessControl.getAccessSnapshot.mockResolvedValueOnce(null);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_TOKEN',
    });

    accessControl.getAccessSnapshot.mockResolvedValueOnce({
      roles: [],
      permissions: [],
      active: false,
    });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 403,
      code: 'ACCOUNT_DISABLED',
    });
  });
});
