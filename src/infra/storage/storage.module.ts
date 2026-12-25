import { Global, Module } from '@nestjs/common';

import { APP_ENV, type AppEnv } from '@/config/env';

import { createS3Client, S3_CLIENT, StorageService } from './storage.service';

@Global()
@Module({
  providers: [
    {
      provide: S3_CLIENT,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => createS3Client(env),
    },
    StorageService,
  ],
  exports: [StorageService],
})
export class StorageModule {}
