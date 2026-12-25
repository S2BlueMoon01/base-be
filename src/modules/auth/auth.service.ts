import { Inject, Injectable } from '@nestjs/common';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { randomToken, randomUuid, sha256Hex } from '@/common/helpers/crypto.helper';
import { addSeconds, isExpired, nowUtc } from '@/common/helpers/date.helper';
import { verifyPassword } from '@/common/helpers/password.helper';
import { normalizeEmail } from '@/common/helpers/sanitize.helper';
import { APP_ENV, type AppEnv } from '@/config/env';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { AuditService } from '../audit';
import { AccessControlService } from '../roles';
import { TOKEN_TYPE_BEARER } from './auth.constants';
import { TokenService } from './token.service';

import type { RefreshToken, User } from '@prisma/client';

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RefreshInput extends RequestMeta {
  refreshToken: string;
}

interface AuthUserView {
  id: string;
  email: string;
  displayName: string;
  roles: string[];
}

export interface AuthResult {
  accessToken: string;
  tokenType: typeof TOKEN_TYPE_BEARER;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresIn: number;
  user: AuthUserView;
}

export interface MeView extends AuthUserView {
  permissions: string[];
}

interface RefreshRecordWithUser extends RefreshToken {
  user: Pick<User, 'id' | 'email' | 'displayName' | 'status' | 'deletedAt'>;
}

type SessionUser = Pick<User, 'id' | 'email' | 'displayName'>;

const USER_STATUS_ACTIVE = 'ACTIVE';
const HTTP_STATUS_FORBIDDEN = 403;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly accessControl: AccessControlService,
    private readonly audit: AuditService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async login(input: LoginInput, meta: RequestMeta = {}): Promise<AuthResult> {
    const email = normalizeEmail(input.email);
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: { id: true, email: true, displayName: true, passwordHash: true, status: true },
    });
    const passwordMatches =
      user !== null && (await verifyPassword(input.password, user.passwordHash));
    if (user === null || !passwordMatches) {
      throw AppError.unauthorized(ERROR_CODES.INVALID_CREDENTIALS, 'Invalid email or password');
    }
    if (user.status !== USER_STATUS_ACTIVE) {
      throw this.accountDisabled();
    }
    const result = await this.issueSession(user, meta);
    await this.audit.record({
      actorId: user.id,
      action: 'auth.login',
      resourceType: 'session',
      resourceId: user.id,
      metadata: { email: user.email },
    });
    return result;
  }

  async refresh(input: RefreshInput): Promise<AuthResult> {
    const tokenHash = sha256Hex(input.refreshToken);
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: { id: true, email: true, displayName: true, status: true, deletedAt: true },
        },
      },
    });
    if (record === null) {
      throw AppError.unauthorized(ERROR_CODES.INVALID_REFRESH_TOKEN, 'Invalid refresh token');
    }
    if (record.revokedAt !== null) {
      await this.handleReuse(record);
    }
    if (isExpired(record.expiresAt)) {
      throw AppError.unauthorized(ERROR_CODES.REFRESH_TOKEN_EXPIRED, 'Refresh token has expired');
    }
    if (record.user.deletedAt !== null) {
      throw AppError.unauthorized(ERROR_CODES.INVALID_REFRESH_TOKEN, 'Invalid refresh token');
    }
    if (record.user.status !== USER_STATUS_ACTIVE) {
      throw this.accountDisabled();
    }

    const rotated = await this.rotate(record, {
      ip: input.ip,
      userAgent: input.userAgent,
    });
    if (!rotated) {
      return this.handleReuse(record);
    }
    const user = record.user;
    const roles = await this.accessControl.getUserRoles(user.id);
    const signed = await this.tokens.signAccessToken({ id: user.id, email: user.email, roles });
    return {
      accessToken: signed.accessToken,
      tokenType: TOKEN_TYPE_BEARER,
      expiresIn: signed.expiresIn,
      refreshToken: rotated.refreshToken,
      refreshExpiresIn: this.env.JWT_REFRESH_TTL_SEC,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        roles,
      },
    };
  }

  async logout(refreshToken?: string): Promise<void> {
    if (refreshToken === undefined || refreshToken.trim() === '') {
      return;
    }
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256Hex(refreshToken), revokedAt: null },
      data: { revokedAt: nowUtc() },
    });
  }

  async logoutAll(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: nowUtc() },
    });
    await this.audit.record({
      actorId: userId,
      action: 'auth.logout_all',
      resourceType: 'session',
      resourceId: userId,
    });
  }

  async me(userId: string): Promise<MeView> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, email: true, displayName: true },
    });
    if (user === null) {
      throw AppError.unauthorized(ERROR_CODES.INVALID_TOKEN, 'User no longer exists');
    }
    const snapshot = await this.accessControl.getAccessSnapshot(userId);
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      roles: snapshot?.roles ?? [],
      permissions: snapshot?.permissions ?? [],
    };
  }

  private async issueSession(user: SessionUser, meta: RequestMeta): Promise<AuthResult> {
    const roles = await this.accessControl.getUserRoles(user.id);
    const signed = await this.tokens.signAccessToken({ id: user.id, email: user.email, roles });
    const refreshToken = randomToken(32);
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        familyId: randomUuid(),
        tokenHash: sha256Hex(refreshToken),
        expiresAt: addSeconds(nowUtc(), this.env.JWT_REFRESH_TTL_SEC),
        ipAddress: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
      },
    });
    return {
      accessToken: signed.accessToken,
      tokenType: TOKEN_TYPE_BEARER,
      expiresIn: signed.expiresIn,
      refreshToken,
      refreshExpiresIn: this.env.JWT_REFRESH_TTL_SEC,
      user: { id: user.id, email: user.email, displayName: user.displayName, roles },
    };
  }

  private async rotate(
    record: RefreshRecordWithUser,
    meta: RequestMeta,
  ): Promise<{ refreshToken: string } | null> {
    const refreshToken = randomToken(32);
    const nextId = randomUuid();
    const now = nowUtc();
    const rotated = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.refreshToken.updateMany({
        where: { id: record.id, revokedAt: null },
        data: { revokedAt: now, replacedById: nextId },
      });
      if (updated.count !== 1) {
        return false;
      }
      await tx.refreshToken.create({
        data: {
          id: nextId,
          userId: record.userId,
          familyId: record.familyId,
          tokenHash: sha256Hex(refreshToken),
          expiresAt: addSeconds(now, this.env.JWT_REFRESH_TTL_SEC),
          ipAddress: meta.ip ?? null,
          userAgent: meta.userAgent ?? null,
        },
      });
      return true;
    });
    return rotated ? { refreshToken } : null;
  }

  private async handleReuse(record: RefreshRecordWithUser): Promise<never> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId: record.familyId, revokedAt: null },
      data: { revokedAt: nowUtc() },
    });
    await this.audit.record({
      actorId: record.userId,
      action: 'auth.refresh_reuse',
      resourceType: 'session',
      resourceId: record.familyId,
    });
    throw AppError.unauthorized(
      ERROR_CODES.REFRESH_TOKEN_REUSE_DETECTED,
      'Refresh token reuse detected',
    );
  }

  private accountDisabled(): AppError {
    return new AppError(HTTP_STATUS_FORBIDDEN, ERROR_CODES.ACCOUNT_DISABLED, 'Account is disabled');
  }
}
