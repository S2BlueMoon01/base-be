import { describe, expect, it, vi } from 'vitest';

import { FilesController } from './files.controller';

import type { FilesService } from './files.service';
import type { FastifyRequest } from 'fastify';

const user = { id: 'user-1', email: 'u@example.com', roles: ['user'] };

function createController() {
  const files = {
    upload: vi.fn().mockResolvedValue({ id: 'file-1' }),
    list: vi.fn().mockResolvedValue([{ id: 'file-1' }]),
    getDownloadUrl: vi.fn().mockResolvedValue({ url: 'https://signed', expiresIn: 300 }),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  return { controller: new FilesController(files as unknown as FilesService), files };
}

describe('FilesController', () => {
  it('uploads the multipart file for the current user', async () => {
    const { controller, files } = createController();
    const buffer = Buffer.from('hello');
    const request = {
      file: vi.fn().mockResolvedValue({
        filename: 'hello.txt',
        mimetype: 'text/plain',
        toBuffer: vi.fn().mockResolvedValue(buffer),
      }),
    };

    await expect(controller.upload(request as unknown as FastifyRequest, user)).resolves.toEqual({
      id: 'file-1',
    });
    expect(files.upload).toHaveBeenCalledWith('user-1', {
      buffer,
      filename: 'hello.txt',
      mimetype: 'text/plain',
    });
  });

  it('rejects requests without a file part', async () => {
    const { controller, files } = createController();
    const request = { file: vi.fn().mockResolvedValue(undefined) };

    await expect(
      controller.upload(request as unknown as FastifyRequest, user),
    ).rejects.toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    expect(files.upload).not.toHaveBeenCalled();
  });

  it('lists files with count metadata', async () => {
    const { controller, files } = createController();

    await expect(controller.list(user)).resolves.toEqual({
      data: [{ id: 'file-1' }],
      meta: { count: 1 },
    });
    expect(files.list).toHaveBeenCalledWith('user-1');
  });

  it('delegates download URL creation and deletion', async () => {
    const { controller, files } = createController();

    await expect(controller.getDownloadUrl({ id: 'file-1' }, user)).resolves.toEqual({
      url: 'https://signed',
      expiresIn: 300,
    });
    expect(files.getDownloadUrl).toHaveBeenCalledWith('user-1', 'file-1');

    await controller.remove({ id: 'file-1' }, user);
    expect(files.remove).toHaveBeenCalledWith('user-1', 'file-1');
  });
});
