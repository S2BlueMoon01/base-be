import { DEFAULT_ROLES, PERMISSION_CATALOG, ROLE_NAMES } from '../src/common/auth/permissions';
import { hashPassword } from '../src/common/helpers/password.helper';
import { normalizeEmail } from '../src/common/helpers/sanitize.helper';

import type { PrismaClient } from '@prisma/client';

export interface SeedOptions {
  adminEmail: string;
  adminPassword: string;
  userEmail: string;
  userPassword: string;
}

function requirePermissionId(ids: Map<string, string>, action: string): string {
  const id = ids.get(action);
  if (id === undefined) {
    throw new Error(`Permission "${action}" was not seeded before roles`);
  }
  return id;
}

export async function seedDatabase(prisma: PrismaClient, options: SeedOptions): Promise<void> {
  const permissionIds = new Map<string, string>();
  for (const definition of PERMISSION_CATALOG) {
    const permission = await prisma.permission.upsert({
      where: { action: definition.action },
      update: { description: definition.description },
      create: { action: definition.action, description: definition.description },
    });
    permissionIds.set(definition.action, permission.id);
  }

  const roleIds = new Map<string, string>();
  for (const definition of DEFAULT_ROLES) {
    const permissionLinks = definition.permissions.map((action) => ({
      permissionId: requirePermissionId(permissionIds, action),
    }));
    const role = await prisma.role.upsert({
      where: { name: definition.name },
      update: {
        description: definition.description,
        isSystem: definition.isSystem,
        permissions: { deleteMany: {}, create: permissionLinks },
      },
      create: {
        name: definition.name,
        description: definition.description,
        isSystem: definition.isSystem,
        permissions: { create: permissionLinks },
      },
    });
    roleIds.set(definition.name, role.id);
  }

  const demoUsers = [
    {
      email: normalizeEmail(options.adminEmail),
      displayName: 'Administrator',
      password: options.adminPassword,
      roleName: ROLE_NAMES.ADMIN,
    },
    {
      email: normalizeEmail(options.userEmail),
      displayName: 'Demo User',
      password: options.userPassword,
      roleName: ROLE_NAMES.USER,
    },
  ];

  for (const demo of demoUsers) {
    const passwordHash = await hashPassword(demo.password);
    const user = await prisma.user.upsert({
      where: { email: demo.email },
      update: { displayName: demo.displayName, status: 'ACTIVE', deletedAt: null },
      create: {
        email: demo.email,
        displayName: demo.displayName,
        passwordHash,
      },
    });
    const roleId = roleIds.get(demo.roleName);
    if (roleId === undefined) {
      throw new Error(`Role "${demo.roleName}" was not seeded`);
    }
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId } },
      update: {},
      create: { userId: user.id, roleId },
    });
  }
}
