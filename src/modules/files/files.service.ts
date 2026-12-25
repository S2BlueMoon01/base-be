import { Inject, Injectable } from '@nestjs/common';

import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { randomUuid } from '@/common/helpers/crypto.helper';
import { nowUtc } from '@/common/helpers/date.helper';
import { sanitizeFilename } from '@/common/helpers/sanitize.helper';
import { APP_ENV, type AppEnv } from '@/config/env';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { StorageService } from '@/infra/storage/storage.service';

import { AuditService } from '../audit';

import type { File as FileRecord } from '@prisma/client';

export interface UploadFileInput {
  buffer: Buffer;
  filename: string;
  mimetype: string;
}

export interface FileView {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface DownloadUrlResult {
  url: string;
  expiresIn: number;
}

function toFileView(record: FileRecord): FileView {
  return {
    id: record.id,
    originalName: record.originalName,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    createdAt: record.createdAt.toISOString(),
  };
}

@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async upload(ownerId: string, input: UploadFileInput): Promise<FileView> {
    if (input.buffer.length === 0) {
      throw AppError.badRequest(ERROR_CODES.BAD_REQUEST, 'Uploaded file is empty');
    }
    if (input.buffer.length > this.env.MAX_UPLOAD_BYTES) {
      throw AppError.payloadTooLarge(
        `File exceeds the maximum size of ${this.env.MAX_UPLOAD_BYTES} bytes`,
      );
    }
    const originalName = sanitizeFilename(input.filename);
    const objectKey = `files/${ownerId}/${randomUuid()}-${originalName}`;
    await this.storage.putObject({
      key: objectKey,
      body: input.buffer,
      contentType: input.mimetype,
    });
    let record: FileRecord;
    try {
      record = await this.prisma.file.create({
        data: {
          ownerId,
          bucket: this.env.S3_BUCKET,
          objectKey,
          originalName,
          mimeType: input.mimetype,
          sizeBytes: input.buffer.length,
        },
      });
    } catch (error) {
      try {
        await this.storage.deleteObject(objectKey);
      } catch {
        // Best-effort cleanup of the orphaned object; keep the original persistence error.
      }
      throw error;
    }
    await this.audit.record({
      actorId: ownerId,
      action: 'file.upload',
      resourceType: 'file',
      resourceId: record.id,
      metadata: { originalName, mimeType: input.mimetype, sizeBytes: record.sizeBytes },
    });
    return toFileView(record);
  }

  async list(ownerId: string): Promise<FileView[]> {
    const records = await this.prisma.file.findMany({
      where: { ownerId, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return records.map((record) => toFileView(record));
  }

  async getDownloadUrl(ownerId: string, fileId: string): Promise<DownloadUrlResult> {
    const record = await this.findOwnedOrThrow(ownerId, fileId);
    const url = await this.storage.getSignedDownloadUrl(record.objectKey);
    return { url, expiresIn: this.env.S3_PRESIGN_EXPIRES_SEC };
  }

  async remove(ownerId: string, fileId: string): Promise<void> {
    const record = await this.findOwnedOrThrow(ownerId, fileId);
    await this.prisma.file.update({
      where: { id: record.id },
      data: { deletedAt: nowUtc() },
    });
    await this.audit.record({
      actorId: ownerId,
      action: 'file.delete',
      resourceType: 'file',
      resourceId: record.id,
      metadata: { originalName: record.originalName },
    });
  }

  private async findOwnedOrThrow(ownerId: string, fileId: string): Promise<FileRecord> {
    const record = await this.prisma.file.findFirst({
      where: { id: fileId, ownerId, deletedAt: null },
    });
    if (record === null) {
      throw AppError.notFound('File');
    }
    return record;
  }
}
