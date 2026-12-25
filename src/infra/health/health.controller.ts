import { Controller, Get, Res } from '@nestjs/common';

import { Public } from '@/common/decorators/public.decorator';
import { SkipRateLimit } from '@/infra/rate-limit/skip-rate-limit.decorator';

import { HealthService } from './health.service';

import type { FastifyReply } from 'fastify';

const SERVICE_UNAVAILABLE = 503;

@Controller('health')
@Public()
@SkipRateLimit()
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  liveness(@Res() reply: FastifyReply): void {
    reply.send(this.health.liveness());
  }

  @Get('ready')
  async readiness(@Res() reply: FastifyReply): Promise<void> {
    const result = await this.health.readiness();
    reply.status(result.status === 'ok' ? 200 : SERVICE_UNAVAILABLE).send(result);
  }
}
