import 'reflect-metadata';

import { createApp } from '@/bootstrap';
import { errorMessage } from '@/common/helpers/error.helper';
import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';
import { loadEnv } from '@/config/env';

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const app = await createApp(env);
  await app.listen(env.PORT, env.HOST);
  const logger = app.get<AppLogger>(APP_LOGGER);
  logger.info({ host: env.HOST, port: env.PORT, nodeEnv: env.NODE_ENV }, 'HTTP server listening');
}

void bootstrap().catch((error: unknown) => {
  process.stderr.write(`Failed to start server: ${errorMessage(error)}\n`);
  process.exitCode = 1;
});
