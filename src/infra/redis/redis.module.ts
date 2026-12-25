import { Global, Module } from '@nestjs/common';

import { REDIS_CLIENT } from './redis.client';
import { RedisService } from './redis.service';

@Global()
@Module({
  providers: [
    RedisService,
    {
      provide: REDIS_CLIENT,
      inject: [RedisService],
      useFactory: (redisService: RedisService) => redisService.connection,
    },
  ],
  exports: [REDIS_CLIENT, RedisService],
})
export class RedisModule {}
