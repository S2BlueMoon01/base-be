import { describe, expect, it, vi } from 'vitest';

import { makeTestEnv } from '@test/helpers/test-env';

import { PrismaService } from './prisma.service';

describe('PrismaService', () => {
  it('connects and disconnects through lifecycle hooks', async () => {
    const service = new PrismaService(makeTestEnv());
    const connect = vi.spyOn(service, '$connect').mockResolvedValue();
    const disconnect = vi.spyOn(service, '$disconnect').mockResolvedValue();

    await service.onModuleInit();
    await service.onModuleDestroy();

    expect(connect).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
