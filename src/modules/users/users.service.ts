import { Inject, Injectable } from '@nestjs/common';

import { ROLE_NAMES } from '@/common/auth/permissions';
import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { nowUtc } from '@/common/helpers/date.helper';
import { decodeCursor, encodeCursor, type CursorPayload } from '@/common/helpers/pagination.helper';
import { hashPassword } from '@/common/helpers/password.helper';
import { prismaErrorCode } from '@/common/helpers/prisma-error.helper';
import { normalizeEmail } from '@/common/helpers/sanitize.helper';
import { APP_ENV, type AppEnv } from '@/config/env';
import { CacheService } from '@/infra/cache/cache.service';
import { buildWelcomeEmail } from '@/infra/mail/mail.templates';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { QueueService } from '@/infra/queue/queue.service';

import { AuditService } from '../audit';
import { AccessControlService } from '../roles';

import type { Prisma } from '@prisma/client';

export interface UserView {
  id: string;
  email: string;
  displayName: string;
  status: 'ACTIVE' | 'DISABLED';
  roles: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateUserInput {
  email: string;
  displayName: string;
  password: string;
  roles?: string[];
}

export interface UpdateUserInput {
  displayName?: string;
  password?: string;
  status?: 'ACTIVE' | 'DISABLED';
  roles?: string[];
}

export interface ListUsersInput {
  cursor?: string;
  limit?: number;
  search?: string;
  status?: 'ACTIVE' | 'DISABLED';
}

export interface UserListResult {
  items: UserView[];
  limit: number;
  nextCursor: string | null;
}

export interface UserDetailResult {
  user: UserView;
  cacheStatus: 'HIT' | 'MISS';
}

const DEFAULT_USER_LIMIT = 20;

const USER_INCLUDE = {
  roles: { include: { role: { select: { name: true } } } },
} satisfies Prisma.UserInclude;

type UserWithRoles = Prisma.UserGetPayload<{ include: typeof USER_INCLUDE }>;

function toUserView(user: UserWithRoles): UserView {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    roles: user.roles
      .map((entry) => entry.role.name)
      .sort((left, right) => left.localeCompare(right)),
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

function buildListWhere(
  input: ListUsersInput,
  cursor: CursorPayload | null,
): Prisma.UserWhereInput {
  const where: Prisma.UserWhereInput = { deletedAt: null };
  if (input.status !== undefined) {
    where.status = input.status;
  }
  if (input.search !== undefined) {
    where.OR = [
      { email: { contains: input.search, mode: 'insensitive' } },
      { displayName: { contains: input.search, mode: 'insensitive' } },
    ];
  }
  if (cursor !== null) {
    const cursorDate = new Date(cursor.createdAt);
    where.AND = [
      {
        OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursor.id } }],
      },
    ];
  }
  return where;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly queue: QueueService,
    private readonly audit: AuditService,
    private readonly accessControl: AccessControlService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async create(input: CreateUserInput, actorId: string | null): Promise<UserView> {
    const roleNames = input.roles ?? [ROLE_NAMES.USER];
    const roleIds = await this.resolveRoleIds(roleNames);
    const email = normalizeEmail(input.email);
    const passwordHash = await hashPassword(input.password);
    let user: UserWithRoles;
    try {
      user = await this.prisma.user.create({
        data: {
          email,
          passwordHash,
          displayName: input.displayName,
          roles: { create: roleIds.map((roleId) => ({ roleId })) },
        },
        include: USER_INCLUDE,
      });
    } catch (error) {
      if (prismaErrorCode(error) === 'P2002') {
        throw AppError.conflict(ERROR_CODES.CONFLICT, 'Email is already registered');
      }
      throw error;
    }
    await this.queue.enqueueMail(buildWelcomeEmail({ to: email, name: user.displayName }));
    await this.audit.record({
      actorId,
      action: 'user.create',
      resourceType: 'user',
      resourceId: user.id,
      metadata: { email, roles: roleNames },
    });
    return toUserView(user);
  }

  async list(input: ListUsersInput = {}): Promise<UserListResult> {
    const limit = input.limit ?? DEFAULT_USER_LIMIT;
    const cursor =
      input.cursor === undefined ? null : decodeCursor(input.cursor, this.env.CURSOR_SECRET);
    const where = buildListWhere(input, cursor);
    const rows = await this.prisma.user.findMany({
      where,
      include: USER_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last !== undefined
        ? encodeCursor(
            { createdAt: last.createdAt.toISOString(), id: last.id },
            this.env.CURSOR_SECRET,
          )
        : null;
    return { items: page.map((row) => toUserView(row)), limit, nextCursor };
  }

  async findOne(id: string): Promise<UserDetailResult> {
    const key = this.detailKey(id);
    const cached = await this.cache.get<UserView>(key);
    if (cached !== undefined) {
      return { user: cached, cacheStatus: 'HIT' };
    }
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      include: USER_INCLUDE,
    });
    if (user === null) {
      throw AppError.notFound('User');
    }
    const view = toUserView(user);
    await this.cache.set(key, view, this.env.CACHE_TTL_SEC);
    return { user: view, cacheStatus: 'MISS' };
  }

  async update(id: string, input: UpdateUserInput, actorId: string | null): Promise<UserView> {
    await this.findActiveUserOrThrow(id);
    const roleIds = input.roles === undefined ? undefined : await this.resolveRoleIds(input.roles);
    const passwordHash =
      input.password === undefined ? undefined : await hashPassword(input.password);
    let user: UserWithRoles;
    try {
      user = await this.prisma.user.update({
        where: { id },
        data: {
          ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(passwordHash === undefined ? {} : { passwordHash }),
          ...(roleIds === undefined
            ? {}
            : { roles: { deleteMany: {}, create: roleIds.map((roleId) => ({ roleId })) } }),
        },
        include: USER_INCLUDE,
      });
    } catch (error) {
      if (prismaErrorCode(error) === 'P2025') {
        throw AppError.notFound('User');
      }
      throw error;
    }
    await this.cache.del(this.detailKey(id));
    if (roleIds !== undefined || input.status !== undefined) {
      await this.accessControl.invalidateUser(id);
    }
    await this.audit.record({
      actorId,
      action: 'user.update',
      resourceType: 'user',
      resourceId: id,
      metadata: {
        fields: Object.entries(input)
          .filter(([, value]) => value !== undefined)
          .map(([field]) => field),
        roles: input.roles,
      },
    });
    return toUserView(user);
  }

  async remove(id: string, actorId: string | null): Promise<void> {
    if (id === actorId) {
      throw AppError.conflict(ERROR_CODES.CANNOT_DELETE_SELF, 'You cannot delete your own account');
    }
    const existing = await this.findActiveUserOrThrow(id);
    const now = nowUtc();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: { deletedAt: now, status: 'DISABLED' },
      });
      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: now },
      });
    });
    await this.cache.del(this.detailKey(id));
    await this.accessControl.invalidateUser(id);
    await this.audit.record({
      actorId,
      action: 'user.delete',
      resourceType: 'user',
      resourceId: id,
      metadata: { email: existing.email },
    });
  }

  private detailKey(id: string): string {
    return this.cache.key('users', 'detail', id);
  }

  private async findActiveUserOrThrow(id: string): Promise<{ id: string; email: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, email: true },
    });
    if (user === null) {
      throw AppError.notFound('User');
    }
    return user;
  }

  private async resolveRoleIds(roleNames: string[]): Promise<string[]> {
    const uniqueNames = [...new Set(roleNames)];
    const roles = await this.prisma.role.findMany({
      where: { name: { in: uniqueNames } },
      select: { id: true, name: true },
    });
    const found = new Set<string>(roles.map((role) => role.name));
    const unknown = uniqueNames.filter((name) => !found.has(name));
    if (unknown.length > 0) {
      throw AppError.badRequest(ERROR_CODES.BAD_REQUEST, `Unknown roles: ${unknown.join(', ')}`, {
        unknown,
      });
    }
    return roles.map((role) => role.id);
  }
}
