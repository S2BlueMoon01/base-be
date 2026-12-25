import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const listAuditLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  actorId: z.uuid().optional(),
  action: z.string().trim().min(1).optional(),
  resourceType: z.string().trim().min(1).optional(),
});

export class ListAuditLogsQueryDto extends createZodDto(listAuditLogsQuerySchema) {}
