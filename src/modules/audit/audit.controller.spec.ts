import { describe, expect, it, vi } from 'vitest';

import { AuditController } from './audit.controller';

import type { AuditService } from './audit.service';

describe('AuditController', () => {
  it('returns audit logs wrapped with pagination metadata', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [{ id: 'log-1' }],
      meta: {
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    });
    const controller = new AuditController({ list } as unknown as AuditService);
    const query = { page: 1, limit: 20 };

    await expect(controller.list(query)).resolves.toEqual({
      data: [{ id: 'log-1' }],
      meta: {
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    });
    expect(list).toHaveBeenCalledWith(query);
  });
});
