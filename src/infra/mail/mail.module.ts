import { Module } from '@nestjs/common';

import { APP_ENV, type AppEnv } from '@/config/env';

import { createMailTransport, MAIL_TRANSPORT, MailService } from './mail.service';

@Module({
  providers: [
    {
      provide: MAIL_TRANSPORT,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => createMailTransport(env),
    },
    MailService,
  ],
  exports: [MailService],
})
export class MailModule {}
