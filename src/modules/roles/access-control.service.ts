import { Inject, Injectable } from '@nestjs/common';

import { ALL_PERMISSIONS, ROLE_NAMES } from '@/common/auth/permissions';
import { APP_ENV, type AppEnv } from '@/config/env';
import { CacheService } from '@/infra/cache/cache.service';
import { PrismaService } from '@/infra/prisma/prisma.service';

export interface AccessSnapshot {
  roles: string[];
  permissions: string[];
  active: boolean;
}

const EMPTY_PERMISSIONS: string[] = [];

@Injectable()
export class AccessControlService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async getAccessSnapshot(userId: string): Promise<AccessSnapshot | null> {
    const key = this.cache.key('perm', 'user', userId);
    const cached = await this.cache.get<AccessSnapshot>(key);
    if (cached !== undefined) {
      return cached;
    }
    const snapshot = await this.loadSnapshot(userId);
    if (snapshot !== null) {
      await this.cache.set(key, snapshot, this.env.PERMISSIONS_CACHE_TTL_SEC);
    }
    return snapshot;
  }

  async getUserRoles(userId: string): Promise<string[]> {
    const snapshot = await this.getAccessSnapshot(userId);
    return snapshot?.roles ?? [];
  }

  async getUserPermissions(userId: string): Promise<string[]> {
    const snapshot = await this.getAccessSnapshot(userId);
    return snapshot?.permissions ?? EMPTY_PERMISSIONS;
  }

  async hasPermission(userId: string, permission: string): Promise<boolean> {
    const permissions = await this.getUserPermissions(userId);
    return permissions.includes(permission);
  }

  async invalidateUser(userId: string): Promise<void> {
    await this.cache.del(this.cache.key('perm', 'user', userId));
  }

  async invalidateAll(): Promise<void> {
    await this.cache.delByPrefix(this.cache.key('perm', 'user'));
  }

  private async loadSnapshot(userId: string): Promise<AccessSnapshot | null> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        status: true,
        roles: {
          select: {
            role: {
              select: {
                name: true,
                permissions: { select: { permission: { select: { action: true } } } },
              },
            },
          },
        },
      },
    });
    if (user === null) {
      return null;
    }
    const roles = user.roles
      .map((entry) => entry.role.name)
      .sort((left, right) => left.localeCompare(right));
    const isAdmin = roles.includes(ROLE_NAMES.ADMIN);
    const permissions = isAdmin
      ? [...ALL_PERMISSIONS]
      : [
          ...new Set(
            user.roles.flatMap((entry) =>
              entry.role.permissions.map((rolePermission) => rolePermission.permission.action),
            ),
          ),
        ].sort((left, right) => left.localeCompare(right));
    return { roles, permissions, active: user.status === 'ACTIVE' };
  }
}
