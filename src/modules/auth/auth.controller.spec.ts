import { describe, expect, it, vi } from 'vitest';

import { AuthController } from './auth.controller';

import type { AuthService } from './auth.service';
import type { FastifyRequest } from 'fastify';

function createController() {
  const auth = {
    login: vi.fn().mockResolvedValue({ accessToken: 'a' }),
    refresh: vi.fn().mockResolvedValue({ accessToken: 'b' }),
    logout: vi.fn().mockResolvedValue(undefined),
    logoutAll: vi.fn().mockResolvedValue(undefined),
    me: vi.fn().mockResolvedValue({ id: 'user-1' }),
  };
  return { controller: new AuthController(auth as unknown as AuthService), auth };
}

const request = {
  ip: '127.0.0.1',
  headers: { 'user-agent': 'vitest-agent' },
} as unknown as FastifyRequest;

describe('AuthController', () => {
  it('delegates login with request metadata', async () => {
    const { controller, auth } = createController();
    const body = { email: 'user@example.com', password: 'StrongPass123' };

    await expect(controller.login(body, request)).resolves.toEqual({ accessToken: 'a' });
    expect(auth.login).toHaveBeenCalledWith(body, {
      ip: '127.0.0.1',
      userAgent: 'vitest-agent',
    });
  });

  it('delegates refresh with request metadata', async () => {
    const { controller, auth } = createController();

    await controller.refresh({ refreshToken: 'raw-refresh' }, request);

    expect(auth.refresh).toHaveBeenCalledWith({
      refreshToken: 'raw-refresh',
      ip: '127.0.0.1',
      userAgent: 'vitest-agent',
    });
  });

  it('delegates logout with optional body', async () => {
    const { controller, auth } = createController();

    await controller.logout({ refreshToken: 'raw-refresh' });
    expect(auth.logout).toHaveBeenCalledWith('raw-refresh');

    await controller.logout();
    expect(auth.logout).toHaveBeenLastCalledWith(undefined);
  });

  it('delegates logout-all and me for the current user', async () => {
    const { controller, auth } = createController();
    const user = { id: 'user-1', email: 'u@example.com', roles: ['user'] };

    await controller.logoutAll(user);
    expect(auth.logoutAll).toHaveBeenCalledWith('user-1');

    await expect(controller.me(user)).resolves.toEqual({ id: 'user-1' });
    expect(auth.me).toHaveBeenCalledWith('user-1');
  });
});
