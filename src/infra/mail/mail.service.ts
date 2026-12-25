import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import nodemailer, { type SentMessageInfo } from 'nodemailer';

import { errorMessage } from '@/common/helpers/error.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { APP_ENV, type AppEnv } from '@/config/env';

import type { MailMessage } from './mail.types';
import type Mail from 'nodemailer/lib/mailer';

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

export interface MailTransport {
  sendMail(options: Mail.Options): Promise<SentMessageInfo>;
  close(): void;
}

export function createMailTransport(env: AppEnv): MailTransport {
  if (env.MAIL_TRANSPORT === 'json') {
    // json transport keeps tests and local dev off the network entirely.
    // eslint-disable-next-line sonarjs/no-clear-text-protocols
    return nodemailer.createTransport({ jsonTransport: true });
  }
  const auth =
    env.MAIL_USER === undefined
      ? undefined
      : { user: env.MAIL_USER, pass: env.MAIL_PASSWORD ?? '' };
  // TLS is environment driven: secure=true for implicit TLS, otherwise STARTTLS is negotiated.

  return nodemailer.createTransport({
    host: env.MAIL_HOST,
    port: env.MAIL_PORT,
    secure: env.MAIL_SECURE,
    requireTLS: !env.MAIL_SECURE,
    auth,
  });
}

@Injectable()
export class MailService implements OnModuleDestroy {
  constructor(
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async send(message: MailMessage): Promise<void> {
    try {
      const info = await this.transport.sendMail({
        from: this.env.MAIL_FROM,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      this.logger.info(
        { messageId: info.messageId, to: message.to, subject: message.subject },
        'mail sent',
      );
    } catch (error) {
      this.logger.error(
        { err: errorMessage(error), to: message.to, subject: message.subject },
        'mail send failed',
      );
      throw error;
    }
  }

  onModuleDestroy(): void {
    this.transport.close();
  }
}
