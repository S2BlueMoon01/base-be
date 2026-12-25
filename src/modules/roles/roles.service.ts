import { Injectable } from '@nestjs/common';

import { PERMISSION_CATALOG, type PermissionDefinition } from '@/common/auth/permissions';
import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { prismaErrorCode } from '@/common/helpers/prisma-error.helper';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { AuditService } from '../audit';
import { AccessControlService } from './access-control.service';

import type { Prisma } from '@prisma/client';

export interface RoleView {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateRoleInput {
  name: string;
  description?: string;
  permissions: string[];
}

export interface UpdateRoleInput {
  description?: string;
  permissions?: string[];
}

const ROLE_INCLUDE = {
  permissions: { include: { permission: true } },
} satisfies Prisma.RoleInclude;

type RoleWithPermissions = Prisma.RoleGetPayload<{ include: typeof ROLE_INCLUDE }>;

function toRoleView(role: RoleWithPermissions): RoleView {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    isSystem: role.isSystem,
    permissions: role.permissions
      .map((entry) => entry.permission.action)
      .sort((left, right) => left.localeCompare(right)),
    createdAt: role.createdAt.toISOString(),
    updatedAt: role.updatedAt.toISOString(),
  };
}

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accessControl: AccessControlService,
    private readonly audit: AuditService,
  ) {}

  listCatalog(): readonly PermissionDefinition[] {
    return PERMISSION_CATALOG;
  }

  async listRoles(): Promise<RoleView[]> {
    const roles = await this.prisma.role.findMany({
      include: ROLE_INCLUDE,
      orderBy: { name: 'asc' },
    });
    return roles.map((role) => toRoleView(role));
  }

  async createRole(input: CreateRoleInput, actorId: string | null): Promise<RoleView> {
    const permissionIds = await this.resolvePermissionIds(input.permissions);
    try {
      const role = await this.prisma.role.create({
        data: {
          name: input.name,
          description: input.description ?? null,
          permissions: { create: permissionIds.map((permissionId) => ({ permissionId })) },
        },
        include: ROLE_INCLUDE,
      });
      await this.audit.record({
        actorId,
        action: 'role.create',
        resourceType: 'role',
        resourceId: role.id,
        metadata: { name: role.name, permissions: input.permissions },
      });
      return toRoleView(role);
    } catch (error) {
      if (prismaErrorCode(error) === 'P2002') {
        throw AppError.conflict(ERROR_CODES.CONFLICT, 'Role already exists');
      }
      throw error;
    }
  }

  async updateRole(id: string, input: UpdateRoleInput, actorId: string | null): Promise<RoleView> {
    const existing = await this.findRoleOrThrow(id);
    if (existing.isSystem) {
      throw AppError.conflict(ERROR_CODES.SYSTEM_ROLE_PROTECTED, 'System roles cannot be modified');
    }
    const permissionIds =
      input.permissions === undefined
        ? undefined
        : await this.resolvePermissionIds(input.permissions);
    const role = await this.prisma.role.update({
      where: { id },
      data: {
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(permissionIds === undefined
          ? {}
          : {
              permissions: {
                deleteMany: {},
                create: permissionIds.map((permissionId) => ({ permissionId })),
              },
            }),
      },
      include: ROLE_INCLUDE,
    });
    await this.invalidateRoleHolders(id);
    await this.audit.record({
      actorId,
      action: 'role.update',
      resourceType: 'role',
      resourceId: role.id,
      metadata: { description: input.description, permissions: input.permissions },
    });
    return toRoleView(role);
  }

  async deleteRole(id: string, actorId: string | null): Promise<void> {
    const existing = await this.prisma.role.findUnique({
      where: { id },
      select: { id: true, name: true, isSystem: true },
    });
    if (existing === null) {
      throw AppError.notFound('Role');
    }
    if (existing.isSystem) {
      throw AppError.conflict(ERROR_CODES.SYSTEM_ROLE_PROTECTED, 'System roles cannot be deleted');
    }
    const holders = await this.prisma.userRole.count({ where: { roleId: id } });
    if (holders > 0) {
      throw AppError.conflict(ERROR_CODES.ROLE_IN_USE, 'Role is assigned to one or more users');
    }
    await this.prisma.role.delete({ where: { id } });
    await this.audit.record({
      actorId,
      action: 'role.delete',
      resourceType: 'role',
      resourceId: id,
      metadata: { name: existing.name },
    });
  }

  private async findRoleOrThrow(id: string): Promise<RoleWithPermissions> {
    const role = await this.prisma.role.findUnique({ where: { id }, include: ROLE_INCLUDE });
    if (role === null) {
      throw AppError.notFound('Role');
    }
    return role;
  }

  private async resolvePermissionIds(permissions: string[]): Promise<string[]> {
    const uniqueActions = [...new Set(permissions)];
    if (uniqueActions.length === 0) {
      return [];
    }
    const records = await this.prisma.permission.findMany({
      where: { action: { in: uniqueActions } },
      select: { id: true, action: true },
    });
    const found = new Set<string>(records.map((record) => record.action));
    const unknown = uniqueActions.filter((action) => !found.has(action));
    if (unknown.length > 0) {
      throw AppError.badRequest(
        ERROR_CODES.BAD_REQUEST,
        `Unknown permissions: ${unknown.join(', ')}`,
        { unknown },
      );
    }
    return records.map((record) => record.id);
  }

  private async invalidateRoleHolders(roleId: string): Promise<void> {
    const holders = await this.prisma.userRole.findMany({
      where: { roleId },
      select: { userId: true },
    });
    await Promise.all(holders.map((holder) => this.accessControl.invalidateUser(holder.userId)));
  }
}
