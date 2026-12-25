import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import { Worker } from 'bullmq';

import { errorMessage } from '@/common/helpers/error.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { loadEnv } from '@/config/env';
import { NEST_LOGGER } from '@/infra/logger/logger';
import { MailService } from '@/infra/mail/mail.service';
import { createMailProcessor } from '@/infra/queue/mail.processor';
import { MAIL_QUEUE_NAME } from '@/infra/queue/queue.constants';
import { redisConnectionFromUrl } from '@/infra/redis/redis-connection';

import { AppModule } from './app.module';

const WORKER_CONCURRENCY = 5;

async function startWorker(): Promise<void> {
  const env = loadEnv();
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest options are plain objects at runtime
  const context = await NestFactory.createApplicationContext(AppModule, { logger: false });
  context.useLogger(context.get(NEST_LOGGER));
  const logger = context.get<AppLogger>(APP_LOGGER);
  const mail = context.get(MailService);

  const worker = new Worker(MAIL_QUEUE_NAME, createMailProcessor(mail), {
    connection: redisConnectionFromUrl(env.REDIS_URL),
    concurrency: WORKER_CONCURRENCY,
  });
  worker.on('completed', (job) => {
    logger.info({ jobId: job.id, queue: MAIL_QUEUE_NAME }, 'mail job completed');
  });
  worker.on('failed', (job, error) => {
    logger.error(
      { jobId: job?.id, queue: MAIL_QUEUE_NAME, err: errorMessage(error) },
      'mail job failed',
    );
  });
  logger.info({ queue: MAIL_QUEUE_NAME, concurrency: WORKER_CONCURRENCY }, 'mail worker started');

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) {
      return;
    }
    stopping = true;
    logger.info({ signal }, 'shutting down mail worker');
    await worker.close();
    await context.close();
  };
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

void startWorker().catch((error: unknown) => {
  process.stderr.write(`Failed to start worker: ${errorMessage(error)}\n`);
  process.exitCode = 1;
});
