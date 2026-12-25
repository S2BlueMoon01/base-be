import { Global, Module, type DynamicModule } from '@nestjs/common';

import { loadEnv, APP_ENV, type AppEnv } from './env';

@Global()
@Module({})
export class ConfigModule {
  static forRoot(env?: AppEnv): DynamicModule {
    return {
      global: true,
      module: ConfigModule,
      providers: [
        {
          provide: APP_ENV,
          useFactory: () => env ?? loadEnv(process.env),
        },
      ],
      exports: [APP_ENV],
    };
  }
}
