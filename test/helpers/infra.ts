import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';

const TEST_DB_IMAGE = 'postgres:16-alpine';
const TEST_REDIS_IMAGE = 'redis:7-alpine';
const TEST_REDIS_PASSWORD = 'testpass';

export interface TestInfrastructure {
  databaseUrl: string;
  redisUrl: string;
  stop: () => Promise<void>;
}

const PRISMA_CLI = path.resolve(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');

function runMigrations(databaseUrl: string): void {
  execFileSync(process.execPath, [PRISMA_CLI, 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'inherit',
  });
}

export async function startTestInfrastructure(): Promise<TestInfrastructure> {
  const [postgres, redis] = await Promise.all([
    new PostgreSqlContainer(TEST_DB_IMAGE)
      .withDatabase('base_be_test')
      .withUsername('postgres')
      .withPassword('postgres')
      .start(),
    new RedisContainer(TEST_REDIS_IMAGE).withPassword(TEST_REDIS_PASSWORD).start(),
  ]);
  const databaseUrl = postgres.getConnectionUri();
  const redisUrl = redis.getConnectionUrl();
  runMigrations(databaseUrl);
  return {
    databaseUrl,
    redisUrl,
    stop: async () => {
      await Promise.all([postgres.stop(), redis.stop()]);
    },
  };
}
