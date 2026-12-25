import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';

import { makeTestEnv } from '@test/helpers/test-env';

import { ACCESS_TOKEN_TYPE } from './auth.constants';
import { TokenService } from './token.service';

function createService(overrides: Record<string, string> = {}) {
  const env = makeTestEnv(overrides);
  return { service: new TokenService(new JwtService({}), env), env };
}

describe('TokenService', () => {
  it('signs and verifies access tokens', async () => {
    const { service } = createService({ JWT_ACCESS_TTL_SEC: '120' });

    const signed = await service.signAccessToken({
      id: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
    });

    expect(signed.expiresIn).toBe(120);
    await expect(service.verifyAccessToken(signed.accessToken)).resolves.toEqual({
      sub: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
      typ: ACCESS_TOKEN_TYPE,
    });
  });

  it('normalizes non-array or mixed roles claims', async () => {
    const { service, env } = createService();
    const jwt = new JwtService({});
    const signingOptions = {
      secret: env.JWT_ACCESS_SECRET,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    };

    const odd = await jwt.signAsync(
      { sub: 'user-1', email: 'u@example.com', roles: 'admin', typ: 'access' },
      signingOptions,
    );
    await expect(service.verifyAccessToken(odd)).resolves.toMatchObject({ roles: [] });

    const mixed = await jwt.signAsync(
      { sub: 'user-1', email: 'u@example.com', roles: ['admin', 42], typ: 'access' },
      signingOptions,
    );
    await expect(service.verifyAccessToken(mixed)).resolves.toMatchObject({ roles: ['admin'] });
  });

  it('rejects tokens with an invalid type or missing claims', async () => {
    const { service, env } = createService();
    const jwt = new JwtService({});
    const signingOptions = {
      secret: env.JWT_ACCESS_SECRET,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    };

    const wrongType = await jwt.signAsync(
      { sub: 'user-1', email: 'u@example.com', typ: 'refresh' },
      signingOptions,
    );
    await expect(service.verifyAccessToken(wrongType)).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_TOKEN,
    });

    const missingEmail = await jwt.signAsync({ sub: 'user-1', typ: 'access' }, signingOptions);
    await expect(service.verifyAccessToken(missingEmail)).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_TOKEN,
    });
  });

  it('maps expired tokens to TOKEN_EXPIRED', async () => {
    const { service, env } = createService();
    const jwt = new JwtService({});
    const expired = await jwt.signAsync(
      { sub: 'user-1', email: 'u@example.com', typ: 'access' },
      {
        secret: env.JWT_ACCESS_SECRET,
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        expiresIn: -10,
      },
    );

    await expect(service.verifyAccessToken(expired)).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.TOKEN_EXPIRED,
    });
  });

  it('maps malformed, tampered or foreign tokens to INVALID_TOKEN', async () => {
    const { service } = createService();

    await expect(service.verifyAccessToken('not-a-jwt')).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_TOKEN,
    });

    const foreign = createService({
      JWT_ACCESS_SECRET: 'another-secret-with-at-least-32-characters',
    });
    const signed = await foreign.service.signAccessToken({
      id: 'user-1',
      email: 'u@example.com',
      roles: [],
    });
    await expect(service.verifyAccessToken(signed.accessToken)).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_TOKEN,
    });
  });

  it('preserves AppError instances raised during verification', async () => {
    const env = makeTestEnv();
    const jwt = {
      verifyAsync: () => Promise.reject(new Error('unexpected')),
    } as unknown as JwtService;
    const service = new TokenService(jwt, env);

    await expect(service.verifyAccessToken('token')).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_TOKEN,
    });
  });
});
