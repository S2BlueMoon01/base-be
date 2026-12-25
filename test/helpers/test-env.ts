import { loadEnv, type AppEnv, type EnvSource } from '@/config/env';

const BASE_TEST_ENV: EnvSource = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/base_be_test',
  REDIS_URL: 'redis://:testpass@localhost:6379/0',
  JWT_ACCESS_SECRET: 'test-access-secret-with-at-least-32-characters',
  CURSOR_SECRET: 'test-cursor-secret',
  LOG_LEVEL: 'silent',
  LOG_PRETTY: 'false',
  MAIL_TRANSPORT: 'json',
  RATE_LIMIT_MAX: '1000',
  RATE_LIMIT_AUTH_MAX: '1000',
  CACHE_PREFIX: 'base-be-test',
  SWAGGER_ENABLED: 'true',
  SEED_ADMIN_PASSWORD: 'Admin@123456',
  SEED_USER_PASSWORD: 'User@123456',
};

export function makeTestEnv(overrides: EnvSource = {}): AppEnv {
  return loadEnv({ ...BASE_TEST_ENV, ...overrides });
}

/** Mirrors an AppEnv back into process.env so AppModule (which reads env at import) picks it up. */
export function applyEnvToProcess(env: AppEnv): void {
  const entries: [string, unknown][] = Object.entries(env);
  for (const [key, value] of entries) {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else if (Array.isArray(value)) {
      process.env[key] = value.join(',');
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      process.env[key] = String(value);
    }
  }
}
