import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { AppError, isAppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { APP_ENV, type AppEnv } from '@/config/env';

import { ACCESS_TOKEN_TYPE } from './auth.constants';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  roles: string[];
  typ: typeof ACCESS_TOKEN_TYPE;
}

export interface SignedAccessToken {
  accessToken: string;
  expiresIn: number;
}

function extractRoles(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((role): role is string => typeof role === 'string');
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async signAccessToken(user: {
    id: string;
    email: string;
    roles: string[];
  }): Promise<SignedAccessToken> {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
      typ: ACCESS_TOKEN_TYPE,
    };
    const accessToken = await this.jwt.signAsync(payload, {
      secret: this.env.JWT_ACCESS_SECRET,
      expiresIn: this.env.JWT_ACCESS_TTL_SEC,
      issuer: this.env.JWT_ISSUER,
      audience: this.env.JWT_AUDIENCE,
    });
    return { accessToken, expiresIn: this.env.JWT_ACCESS_TTL_SEC };
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    let payload: Record<string, unknown>;
    try {
      payload = await this.jwt.verifyAsync<Record<string, unknown>>(token, {
        secret: this.env.JWT_ACCESS_SECRET,
        issuer: this.env.JWT_ISSUER,
        audience: this.env.JWT_AUDIENCE,
      });
    } catch (error) {
      throw this.mapVerificationError(error);
    }
    const { sub, email, roles, typ } = payload;
    if (typ !== ACCESS_TOKEN_TYPE || typeof sub !== 'string' || typeof email !== 'string') {
      throw AppError.unauthorized(ERROR_CODES.INVALID_TOKEN, 'Invalid access token');
    }
    return { sub, email, roles: extractRoles(roles), typ: ACCESS_TOKEN_TYPE };
  }

  private mapVerificationError(error: unknown): AppError {
    if (isAppError(error)) {
      return error;
    }
    const name = error instanceof Error ? error.name : '';
    if (name === 'TokenExpiredError') {
      return AppError.unauthorized(ERROR_CODES.TOKEN_EXPIRED, 'Access token has expired');
    }
    return AppError.unauthorized(ERROR_CODES.INVALID_TOKEN, 'Invalid access token');
  }
}
