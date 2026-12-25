import { Module, type Provider } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';

import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { ResponseEnvelopeInterceptor } from '@/common/http/response-envelope.interceptor';
import { ConfigModule } from '@/config/config.module';
import { CacheModule } from '@/infra/cache/cache.module';
import { HealthModule } from '@/infra/health/health.module';
import { IdempotencyInterceptor } from '@/infra/idempotency/idempotency.interceptor';
import { IdempotencyModule } from '@/infra/idempotency/idempotency.module';
import { LockModule } from '@/infra/lock/lock.module';
import { LoggerModule } from '@/infra/logger/logger.module';
import { MailModule } from '@/infra/mail/mail.module';
import { MetricsModule } from '@/infra/metrics/metrics.module';
import { PrismaModule } from '@/infra/prisma/prisma.module';
import { QueueModule } from '@/infra/queue/queue.module';
import { RateLimitGuard } from '@/infra/rate-limit/rate-limit.guard';
import { RateLimitModule } from '@/infra/rate-limit/rate-limit.module';
import { RedisModule } from '@/infra/redis/redis.module';
import { StorageModule } from '@/infra/storage/storage.module';
import { AuditModule } from '@/modules/audit';
import { AuthGuard, AuthModule, PermissionsGuard } from '@/modules/auth';
import { FilesModule } from '@/modules/files';
import { RolesModule } from '@/modules/roles';
import { UsersModule } from '@/modules/users';

const globalProviders: Provider[] = [
  { provide: APP_GUARD, useClass: AuthGuard },
  { provide: APP_GUARD, useClass: RateLimitGuard },
  { provide: APP_GUARD, useClass: PermissionsGuard },
  // Idempotency must wrap the envelope interceptor so cached bodies are already enveloped.
  { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
  { provide: APP_FILTER, useClass: AllExceptionsFilter },
  { provide: APP_PIPE, useValue: new ZodValidationPipe() },
];

@Module({
  imports: [
    ConfigModule.forRoot(),
    LoggerModule,
    PrismaModule,
    RedisModule,
    CacheModule,
    LockModule,
    RateLimitModule,
    IdempotencyModule,
    MetricsModule,
    HealthModule,
    StorageModule,
    MailModule,
    QueueModule,
    AuditModule,
    RolesModule,
    AuthModule,
    UsersModule,
    FilesModule,
  ],
  providers: globalProviders,
})
export class AppModule {}
