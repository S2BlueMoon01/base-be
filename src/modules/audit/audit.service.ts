import { Inject, Injectable } from '@nestjs/common';

import { errorMessage } from '@/common/helpers/error.helper';
import {
  buildPageMeta,
  parsePageParams,
  type PageMeta,
  type PageParams,
} from '@/common/helpers/pagination.helper';
import { requestContext } from '@/common/helpers/request-context';
import { redactSensitive } from '@/common/helpers/sanitize.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { PrismaService } from '@/infra/prisma/prisma.service';

import type { AuditLog, Prisma } from '@prisma/client';

export interface RecordAuditInput {
  actorId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface ListAuditInput {
  page?: number;
  limit?: number;
  actorId?: string;
  action?: string;
  resourceType?: string;
}

export interface AuditLogView {
  id: string;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface AuditListResult {
  items: AuditLogView[];
  meta: PageMeta;
}

export function toAuditLogView(record: AuditLog): AuditLogView {
  return {
    id: record.id,
    actorId: record.actorId,
    action: record.action,
    resourceType: record.resourceType,
    resourceId: record.resourceId,
    metadata: record.metadata,
    ipAddress: record.ipAddress,
    userAgent: record.userAgent,
    requestId: record.requestId,
    createdAt: record.createdAt.toISOString(),
  };
}

function buildWhere(input: ListAuditInput): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  if (input.actorId !== undefined) {
    where.actorId = input.actorId;
  }
  if (input.action !== undefined) {
    where.action = input.action;
  }
  if (input.resourceType !== undefined) {
    where.resourceType = input.resourceType;
  }
  return where;
}

@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
  ) {}

  async record(input: RecordAuditInput): Promise<void> {
    const context = requestContext.get();
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId: input.actorId ?? null,
          action: input.action,
          resourceType: input.resourceType,
          resourceId: input.resourceId ?? null,
          metadata:
            input.metadata === undefined
              ? undefined
              : (redactSensitive(input.metadata) as Prisma.InputJsonValue),
          ipAddress: input.ipAddress ?? context?.ip ?? null,
          userAgent: input.userAgent ?? context?.userAgent ?? null,
          requestId: input.requestId ?? context?.requestId ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(
        { action: input.action, err: errorMessage(error) },
        'audit log write failed',
      );
    }
  }

  async list(input: ListAuditInput): Promise<AuditListResult> {
    const params: PageParams = parsePageParams({ page: input.page, limit: input.limit });
    const where = buildWhere(input);
    const [total, records] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: params.skip,
        take: params.limit,
      }),
    ]);
    return {
      items: records.map((record) => toAuditLogView(record)),
      meta: buildPageMeta(total, params),
    };
  }
}
