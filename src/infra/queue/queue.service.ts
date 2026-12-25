import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';

import { errorMessage } from '@/common/helpers/error.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { APP_ENV, type AppEnv } from '@/config/env';
import type { MailMessage } from '@/infra/mail/mail.types';

import { redisConnectionFromUrl } from '../redis/redis-connection';
import {
  DEFAULT_BACKOFF_DELAY_MS,
  DEFAULT_JOB_ATTEMPTS,
  KEEP_COMPLETED_JOBS,
  KEEP_FAILED_JOBS,
  MAIL_QUEUE_NAME,
  SEND_MAIL_JOB,
} from './queue.constants';

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly queue: Queue<MailMessage>;

  constructor(
    @Inject(APP_ENV) env: AppEnv,
    @Inject(APP_LOGGER) private readonly logger: AppLogger,
  ) {
    this.queue = new Queue<MailMessage>(MAIL_QUEUE_NAME, {
      connection: redisConnectionFromUrl(env.REDIS_URL),
      defaultJobOptions: {
        attempts: DEFAULT_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: DEFAULT_BACKOFF_DELAY_MS },
        removeOnComplete: KEEP_COMPLETED_JOBS,
        removeOnFail: KEEP_FAILED_JOBS,
      },
    });
    this.queue.on('error', (error: Error) => {
      this.logger.warn({ err: errorMessage(error) }, 'mail queue error');
    });
  }

  async enqueueMail(message: MailMessage): Promise<void> {
    try {
      await this.queue.add(SEND_MAIL_JOB, message);
    } catch (error) {
      this.logger.error({ err: errorMessage(error), to: message.to }, 'mail enqueue failed');
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.queue.close();
    } catch (error) {
      this.logger.warn({ err: errorMessage(error) }, 'mail queue close failed');
    }
  }
}
