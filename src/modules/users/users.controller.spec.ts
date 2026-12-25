import { describe, expect, it, vi } from 'vitest';

import { CACHE_STATUS_HEADER } from '@/common/constants';

import { UsersController } from './users.controller';

import type { UsersService } from './users.service';
import type { FastifyReply } from 'fastify';

const actor = { id: 'actor-1', email: 'admin@example.com', roles: ['admin'] };

function createController() {
  const users = {
    create: vi.fn().mockResolvedValue({ id: 'user-1' }),
    list: vi.fn().mockResolvedValue({ items: [{ id: 'user-1' }], limit: 20, nextCursor: 'next' }),
    findOne: vi.fn().mockResolvedValue({
      user: { id: 'user-1' },
      cacheStatus: 'MISS',
    }),
    update: vi.fn().mockResolvedValue({ id: 'user-1' }),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  return { controller: new UsersController(users as unknown as UsersService), users };
}

describe('UsersController', () => {
  it('delegates create, update and remove with the current actor', async () => {
    const { controller, users } = createController();
    const createBody = {
      email: 'user@example.com',
      displayName: 'User',
      password: 'StrongPass123',
    };

    await controller.create(createBody, actor);
    expect(users.create).toHaveBeenCalledWith(createBody, 'actor-1');

    await controller.update({ id: 'user-1' }, { displayName: 'New' }, actor);
    expect(users.update).toHaveBeenCalledWith('user-1', { displayName: 'New' }, 'actor-1');

    await controller.remove({ id: 'user-1' }, actor);
    expect(users.remove).toHaveBeenCalledWith('user-1', 'actor-1');
  });

  it('wraps list results with cursor metadata', async () => {
    const { controller, users } = createController();
    const query = { limit: 20 };

    await expect(controller.list(query)).resolves.toEqual({
      data: [{ id: 'user-1' }],
      meta: { limit: 20, nextCursor: 'next' },
    });
    expect(users.list).toHaveBeenCalledWith(query);
  });

  it('sets the cache status header on detail reads', async () => {
    const { controller, users } = createController();
    const reply = { header: vi.fn() };

    await expect(
      controller.findOne({ id: 'user-1' }, reply as unknown as FastifyReply),
    ).resolves.toEqual({ id: 'user-1' });
    expect(users.findOne).toHaveBeenCalledWith('user-1');
    expect(reply.header).toHaveBeenCalledWith(CACHE_STATUS_HEADER, 'MISS');
  });
});
