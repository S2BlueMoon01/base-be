import { Module } from '@nestjs/common';

import { QueueModule } from '@/infra/queue/queue.module';

import { AuditModule } from '../audit';
import { RolesModule } from '../roles';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [AuditModule, RolesModule, QueueModule],
  controllers: [UsersController],
  providers: [UsersService],
})
export class UsersModule {}
