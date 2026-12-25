import { describe, expect, it, vi } from 'vitest';

import { PERMISSION_CATALOG } from '@/common/auth/permissions';

import { RolesController } from './roles.controller';

import type { RolesService } from './roles.service';

function createController() {
  const roles = {
    listCatalog: vi.fn().mockReturnValue(PERMISSION_CATALOG),
    listRoles: vi.fn().mockResolvedValue([{ id: 'role-1' }]),
    createRole: vi.fn().mockResolvedValue({ id: 'role-1' }),
    updateRole: vi.fn().mockResolvedValue({ id: 'role-1' }),
    deleteRole: vi.fn().mockResolvedValue(undefined),
  };
  return { controller: new RolesController(roles as unknown as RolesService), roles };
}

describe('RolesController', () => {
  it('delegates catalog and list queries', async () => {
    const { controller, roles } = createController();
    expect(controller.listCatalog()).toBe(PERMISSION_CATALOG);
    await expect(controller.list()).resolves.toEqual([{ id: 'role-1' }]);
    expect(roles.listRoles).toHaveBeenCalledTimes(1);
  });

  it('passes the current actor to mutations and defaults to null', async () => {
    const { controller, roles } = createController();
    const body = { name: 'editor', permissions: [] };

    await controller.create(body, { id: 'actor-1', email: 'a@b.c', roles: ['admin'] });
    expect(roles.createRole).toHaveBeenCalledWith(body, 'actor-1');

    await controller.create(body);
    expect(roles.createRole).toHaveBeenLastCalledWith(body, null);

    await controller.update({ id: 'role-1' }, { description: 'd' });
    expect(roles.updateRole).toHaveBeenCalledWith('role-1', { description: 'd' }, null);

    await controller.update({ id: 'role-1' }, {}, { id: 'actor-2', email: 'b@c.d', roles: [] });
    expect(roles.updateRole).toHaveBeenLastCalledWith('role-1', {}, 'actor-2');

    await controller.remove({ id: 'role-1' }, { id: 'actor-3', email: 'c@d.e', roles: [] });
    expect(roles.deleteRole).toHaveBeenCalledWith('role-1', 'actor-3');
    await controller.remove({ id: 'role-1' });
    expect(roles.deleteRole).toHaveBeenLastCalledWith('role-1', null);
  });
});
