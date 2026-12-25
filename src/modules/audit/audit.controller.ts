import { Controller, Get, Query } from '@nestjs/common';

import { PERMISSIONS } from '@/common/auth/permissions';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { envelope } from '@/common/http/api-envelope';

import { ListAuditLogsQueryDto } from './audit.dto';
import { AuditService } from './audit.service';

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.AUDIT_READ)
  async list(@Query() query: ListAuditLogsQueryDto) {
    const result = await this.audit.list(query);
    return envelope(result.items, { ...result.meta });
  }
}
