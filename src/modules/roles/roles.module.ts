import { Module } from '@nestjs/common';

import { AuditModule } from '../audit';
import { AccessControlService } from './access-control.service';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';

@Module({
  imports: [AuditModule],
  controllers: [RolesController],
  providers: [AccessControlService, RolesService],
  exports: [AccessControlService],
})
export class RolesModule {}
