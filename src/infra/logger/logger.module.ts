import { Global, Module } from '@nestjs/common';

import { APP_LOGGER } from '@/common/logger/app-logger';
import { APP_ENV, type AppEnv } from '@/config/env';

import { createPinoLogger, NEST_LOGGER, NestLoggerAdapter, PinoAppLogger } from './logger';

@Global()
@Module({
  providers: [
    {
      provide: APP_LOGGER,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => {
        const pino = createPinoLogger({ level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });
        return new PinoAppLogger(pino);
      },
    },
    {
      provide: NEST_LOGGER,
      inject: [APP_LOGGER],
      useFactory: (appLogger: PinoAppLogger): NestLoggerAdapter => appLogger.nestAdapter(),
    },
  ],
  exports: [APP_LOGGER, NEST_LOGGER],
})
export class LoggerModule {}
