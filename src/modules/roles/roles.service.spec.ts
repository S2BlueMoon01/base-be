import { describe, expect, it, vi } from 'vitest';

import { PERMISSION_CATALOG } from '@/common/auth/permissions';
import { ERROR_CODES } from '@/common/errors/error-codes';
import type { PrismaService } from '@/infra/prisma/prisma.service';

import { RolesService } from './roles.service';

import type { AuditService } from '../audit';
import type { AccessControlService } from './access-control.service';

function roleRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'role-1',
    name: 'editor',
    description: 'Editor',
    isSystem: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    permissions: [{ permission: { action: 'users:read' } }],
    ...overrides,
  };
}

function createContext() {
  const prisma = {
    role: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    permission: { findMany: vi.fn() },
    userRole: { count: vi.fn(), findMany: vi.fn() },
  };
  const accessControl = { invalidateUser: vi.fn().mockResolvedValue(undefined) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const service = new RolesService(
    prisma as unknown as PrismaService,
    accessControl as unknown as AccessControlService,
    audit as unknown as AuditService,
  );
  return { prisma, accessControl, audit, service };
}

describe('RolesService', () => {
  it('exposes the static permission catalog', () => {
    const { service } = createContext();
    expect(service.listCatalog()).toBe(PERMISSION_CATALOG);
  });

  it('lists roles with sorted permissions and ISO timestamps', async () => {
    const { prisma, service } = createContext();
    prisma.role.findMany.mockResolvedValue([
      roleRecord({
        permissions: [
          { permission: { action: 'users:read' } },
          { permission: { action: 'audit:read' } },
        ],
      }),
    ]);

    await expect(service.listRoles()).resolves.toEqual([
      {
        id: 'role-1',
        name: 'editor',
        description: 'Editor',
        isSystem: false,
        permissions: ['audit:read', 'users:read'],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    ]);
  });

  it('creates a role with resolved permissions and audits the change', async () => {
    const { prisma, audit, service } = createContext();
    prisma.permission.findMany.mockResolvedValue([
      { id: 'perm-1', action: 'users:read' },
      { id: 'perm-2', action: 'audit:read' },
    ]);
    prisma.role.create.mockResolvedValue(roleRecord());

    const result = await service.createRole(
      {
        name: 'editor',
        description: 'Editor',
        permissions: ['users:read', 'audit:read', 'users:read'],
      },
      'actor-1',
    );

    expect(prisma.permission.findMany).toHaveBeenCalledWith({
      where: { action: { in: ['users:read', 'audit:read'] } },
      select: { id: true, action: true },
    });
    expect(prisma.role.create).toHaveBeenCalledWith({
      data: {
        name: 'editor',
        description: 'Editor',
        permissions: { create: [{ permissionId: 'perm-1' }, { permissionId: 'perm-2' }] },
      },
      include: { permissions: { include: { permission: true } } },
    });
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'actor-1',
      action: 'role.create',
      resourceType: 'role',
      resourceId: 'role-1',
      metadata: { name: 'editor', permissions: ['users:read', 'audit:read', 'users:read'] },
    });
    expect(result.name).toBe('editor');
  });

  it('creates a role without permissions and without a description', async () => {
    const { prisma, service } = createContext();
    prisma.role.create.mockResolvedValue(roleRecord({ description: null, permissions: [] }));

    await service.createRole({ name: 'empty', permissions: [] }, null);

    expect(prisma.permission.findMany).not.toHaveBeenCalled();
    expect(prisma.role.create).toHaveBeenCalledWith({
      data: { name: 'empty', description: null, permissions: { create: [] } },
      include: { permissions: { include: { permission: true } } },
    });
  });

  it('rejects unknown permissions', async () => {
    const { prisma, service } = createContext();
    prisma.permission.findMany.mockResolvedValue([{ id: 'perm-1', action: 'users:read' }]);

    await expect(
      service.createRole({ name: 'editor', permissions: ['users:read', 'ghost:write'] }, null),
    ).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.BAD_REQUEST,
      message: 'Unknown permissions: ghost:write',
    });
  });

  it('maps unique violations to a conflict', async () => {
    const { prisma, service } = createContext();
    prisma.permission.findMany.mockResolvedValue([]);
    prisma.role.create.mockRejectedValue(
      Object.assign(new Error('dup'), { name: 'PrismaClientKnownRequestError', code: 'P2002' }),
    );

    await expect(
      service.createRole({ name: 'editor', permissions: [] }, null),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.CONFLICT,
    });
  });

  it('rethrows unexpected persistence errors', async () => {
    const { prisma, service } = createContext();
    prisma.permission.findMany.mockResolvedValue([]);
    const failure = new Error('connection lost');
    prisma.role.create.mockRejectedValue(failure);

    await expect(service.createRole({ name: 'editor', permissions: [] }, null)).rejects.toBe(
      failure,
    );
  });

  it('updates a custom role, replaces permissions and invalidates holders', async () => {
    const { prisma, accessControl, audit, service } = createContext();
    prisma.role.findUnique.mockResolvedValue(roleRecord());
    prisma.permission.findMany.mockResolvedValue([{ id: 'perm-9', action: 'files:read' }]);
    prisma.role.update.mockResolvedValue(roleRecord({ description: 'Updated' }));
    prisma.userRole.findMany.mockResolvedValue([{ userId: 'user-1' }, { userId: 'user-2' }]);

    const result = await service.updateRole(
      'role-1',
      { description: 'Updated', permissions: ['files:read'] },
      'actor-1',
    );

    expect(prisma.role.update).toHaveBeenCalledWith({
      where: { id: 'role-1' },
      data: {
        description: 'Updated',
        permissions: {
          deleteMany: {},
          create: [{ permissionId: 'perm-9' }],
        },
      },
      include: { permissions: { include: { permission: true } } },
    });
    expect(accessControl.invalidateUser).toHaveBeenCalledWith('user-1');
    expect(accessControl.invalidateUser).toHaveBeenCalledWith('user-2');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'role.update', resourceId: 'role-1' }),
    );
    expect(result.description).toBe('Updated');
  });

  it('updates only the description when permissions are omitted', async () => {
    const { prisma, service } = createContext();
    prisma.role.findUnique.mockResolvedValue(roleRecord());
    prisma.role.update.mockResolvedValue(roleRecord());
    prisma.userRole.findMany.mockResolvedValue([]);

    await service.updateRole('role-1', {}, null);

    expect(prisma.permission.findMany).not.toHaveBeenCalled();
    expect(prisma.role.update).toHaveBeenCalledWith({
      where: { id: 'role-1' },
      data: {},
      include: { permissions: { include: { permission: true } } },
    });
  });

  it('protects system roles and missing roles on update', async () => {
    const { prisma, service } = createContext();
    prisma.role.findUnique.mockResolvedValueOnce(null);
    await expect(service.updateRole('missing', {}, null)).rejects.toMatchObject({
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
    });

    prisma.role.findUnique.mockResolvedValueOnce(roleRecord({ isSystem: true }));
    await expect(service.updateRole('role-1', {}, null)).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.SYSTEM_ROLE_PROTECTED,
    });
  });

  it('deletes unused custom roles and audits the removal', async () => {
    const { prisma, audit, service } = createContext();
    prisma.role.findUnique.mockResolvedValue({ id: 'role-1', name: 'editor', isSystem: false });
    prisma.userRole.count.mockResolvedValue(0);
    prisma.role.delete.mockResolvedValue({});

    await service.deleteRole('role-1', 'actor-1');

    expect(prisma.role.delete).toHaveBeenCalledWith({ where: { id: 'role-1' } });
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'actor-1',
      action: 'role.delete',
      resourceType: 'role',
      resourceId: 'role-1',
      metadata: { name: 'editor' },
    });
  });

  it('rejects deleting missing, system or assigned roles', async () => {
    const { prisma, service } = createContext();
    prisma.role.findUnique.mockResolvedValueOnce(null);
    await expect(service.deleteRole('missing', null)).rejects.toMatchObject({ status: 404 });

    prisma.role.findUnique.mockResolvedValueOnce({ id: 'role-1', name: 'admin', isSystem: true });
    await expect(service.deleteRole('role-1', null)).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.SYSTEM_ROLE_PROTECTED,
    });

    prisma.role.findUnique.mockResolvedValueOnce({ id: 'role-1', name: 'editor', isSystem: false });
    prisma.userRole.count.mockResolvedValue(2);
    await expect(service.deleteRole('role-1', null)).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ROLE_IN_USE,
    });
    expect(prisma.role.delete).not.toHaveBeenCalled();
  });
});
