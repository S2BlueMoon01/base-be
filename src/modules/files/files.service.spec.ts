import { describe, expect, it, vi } from 'vitest';

import { ERROR_CODES } from '@/common/errors/error-codes';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import type { StorageService } from '@/infra/storage/storage.service';

import { makeTestEnv } from '@test/helpers/test-env';

import { FilesService } from './files.service';

import type { AuditService } from '../audit';

function fileRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'file-1',
    ownerId: 'user-1',
    bucket: 'base-be-files',
    objectKey: 'files/user-1/key-report.pdf',
    originalName: 'report.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 4,
    deletedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function createContext(envOverrides: Record<string, string> = {}) {
  const prisma = {
    file: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  };
  const storage = {
    putObject: vi.fn().mockResolvedValue(undefined),
    getSignedDownloadUrl: vi.fn().mockResolvedValue('https://storage.local/signed'),
    deleteObject: vi.fn().mockResolvedValue(undefined),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const env = makeTestEnv(envOverrides);
  const service = new FilesService(
    prisma as unknown as PrismaService,
    storage as unknown as StorageService,
    audit as unknown as AuditService,
    env,
  );
  return { prisma, storage, audit, env, service };
}

describe('FilesService.upload', () => {
  it('stores the object, creates the record and audits the upload', async () => {
    const { prisma, storage, audit, service } = createContext();
    prisma.file.create.mockResolvedValue(fileRecord());

    const result = await service.upload('user-1', {
      buffer: Buffer.from('data'),
      filename: '../evil/report.pdf',
      mimetype: 'application/pdf',
    });

    expect(storage.putObject).toHaveBeenCalledWith({
      key: expect.stringMatching(/^files\/user-1\/[0-9a-f-]+-report\.pdf$/),
      body: Buffer.from('data'),
      contentType: 'application/pdf',
    });
    expect(prisma.file.create).toHaveBeenCalledWith({
      data: {
        ownerId: 'user-1',
        bucket: 'base-be-files',
        objectKey: storage.putObject.mock.calls[0]![0].key,
        originalName: 'report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 4,
      },
    });
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'user-1',
      action: 'file.upload',
      resourceType: 'file',
      resourceId: 'file-1',
      metadata: { originalName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: 4 },
    });
    expect(result).toEqual({
      id: 'file-1',
      originalName: 'report.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 4,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('rejects empty and oversized files before touching storage', async () => {
    const { storage, service } = createContext({ MAX_UPLOAD_BYTES: '4' });

    await expect(
      service.upload('user-1', {
        buffer: Buffer.alloc(0),
        filename: 'a.txt',
        mimetype: 'text/plain',
      }),
    ).rejects.toMatchObject({ status: 400, code: ERROR_CODES.BAD_REQUEST });

    await expect(
      service.upload('user-1', {
        buffer: Buffer.alloc(5),
        filename: 'a.txt',
        mimetype: 'text/plain',
      }),
    ).rejects.toMatchObject({ status: 413, code: ERROR_CODES.PAYLOAD_TOO_LARGE });
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('deletes the stored object when persisting metadata fails', async () => {
    const { prisma, storage, service } = createContext();
    const failure = new Error('db write failed');
    prisma.file.create.mockRejectedValue(failure);

    await expect(
      service.upload('user-1', {
        buffer: Buffer.from('data'),
        filename: 'a.txt',
        mimetype: 'text/plain',
      }),
    ).rejects.toBe(failure);
    expect(storage.deleteObject).toHaveBeenCalledWith(storage.putObject.mock.calls[0]![0].key);
  });

  it('tolerates cleanup failures and propagates storage errors', async () => {
    const { prisma, storage, service } = createContext();
    prisma.file.create.mockRejectedValue(new Error('db write failed'));
    storage.deleteObject.mockRejectedValue(new Error('cleanup failed'));

    await expect(
      service.upload('user-1', {
        buffer: Buffer.from('data'),
        filename: 'a.txt',
        mimetype: 'text/plain',
      }),
    ).rejects.toThrow('db write failed');

    storage.putObject.mockRejectedValue(new Error('bucket offline'));
    await expect(
      service.upload('user-1', {
        buffer: Buffer.from('data'),
        filename: 'a.txt',
        mimetype: 'text/plain',
      }),
    ).rejects.toThrow('bucket offline');
  });
});

describe('FilesService reads and deletes', () => {
  it('lists only active files of the owner', async () => {
    const { prisma, service } = createContext();
    prisma.file.findMany.mockResolvedValue([fileRecord()]);

    const result = await service.list('user-1');

    expect(prisma.file.findMany).toHaveBeenCalledWith({
      where: { ownerId: 'user-1', deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    expect(result).toHaveLength(1);
  });

  it('returns a presigned download URL for owned files', async () => {
    const { prisma, storage, service } = createContext({ S3_PRESIGN_EXPIRES_SEC: '120' });
    prisma.file.findFirst.mockResolvedValue(fileRecord());

    await expect(service.getDownloadUrl('user-1', 'file-1')).resolves.toEqual({
      url: 'https://storage.local/signed',
      expiresIn: 120,
    });
    expect(prisma.file.findFirst).toHaveBeenCalledWith({
      where: { id: 'file-1', ownerId: 'user-1', deletedAt: null },
    });
    expect(storage.getSignedDownloadUrl).toHaveBeenCalledWith('files/user-1/key-report.pdf');
  });

  it('hides missing or foreign files behind not found', async () => {
    const { prisma, service } = createContext();
    prisma.file.findFirst.mockResolvedValue(null);

    await expect(service.getDownloadUrl('user-1', 'file-x')).rejects.toMatchObject({
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
  });

  it('soft deletes owned files and audits the deletion', async () => {
    const { prisma, audit, service } = createContext();
    prisma.file.findFirst.mockResolvedValue(fileRecord());
    prisma.file.update.mockResolvedValue(fileRecord({ deletedAt: new Date() }));

    await service.remove('user-1', 'file-1');

    expect(prisma.file.update).toHaveBeenCalledWith({
      where: { id: 'file-1' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'user-1',
      action: 'file.delete',
      resourceType: 'file',
      resourceId: 'file-1',
      metadata: { originalName: 'report.pdf' },
    });
  });

  it('rejects deleting missing or foreign files', async () => {
    const { prisma, service } = createContext();
    prisma.file.findFirst.mockResolvedValue(null);

    await expect(service.remove('user-1', 'file-x')).rejects.toMatchObject({ status: 404 });
    expect(prisma.file.update).not.toHaveBeenCalled();
  });
});
