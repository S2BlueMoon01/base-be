import { describe, expect, it } from 'vitest';

import { loadEnv, type EnvSource } from './env';

const baseEnv: EnvSource = {
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/base_be',
  REDIS_URL: 'redis://:secret@localhost:6379/0',
  JWT_ACCESS_SECRET: 'a-test-access-secret-with-at-least-32-chars',
};

describe('loadEnv', () => {
  it('applies development defaults', () => {
    const env = loadEnv(baseEnv);

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.HOST).toBe('0.0.0.0');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.LOG_PRETTY).toBe(false);
    expect(env.JWT_ACCESS_TTL_SEC).toBe(900);
    expect(env.JWT_REFRESH_TTL_SEC).toBe(2_592_000);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173']);
    expect(env.SWAGGER_ENABLED).toBe(true);
    expect(env.MAIL_TRANSPORT).toBe('smtp');
    expect(env.S3_FORCE_PATH_STYLE).toBe(true);
    expect(env.SEED_ADMIN_PASSWORD).toBeUndefined();
    expect(env.CURSOR_SECRET).toMatch(/^[a-f\d]{64}$/);
  });

  it('coerces numbers, booleans and csv lists', () => {
    const env = loadEnv({
      ...baseEnv,
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_PRETTY: 'true',
      TRUST_PROXY: 'true',
      SWAGGER_ENABLED: 'false',
      CORS_ORIGINS: 'https://a.example , https://b.example,',
      RATE_LIMIT_MAX: '50',
      S3_ACCESS_KEY_ID: 'prod-key',
      S3_SECRET_ACCESS_KEY: 'prod-secret',
    });

    expect(env.PORT).toBe(8080);
    expect(env.LOG_PRETTY).toBe(true);
    expect(env.TRUST_PROXY).toBe(true);
    expect(env.SWAGGER_ENABLED).toBe(false);
    expect(env.CORS_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
    expect(env.RATE_LIMIT_MAX).toBe(50);
  });

  it('uses an explicit cursor secret when provided', () => {
    const env = loadEnv({ ...baseEnv, CURSOR_SECRET: 'explicit-cursor-secret' });

    expect(env.CURSOR_SECRET).toBe('explicit-cursor-secret');
  });

  it('rejects missing required variables', () => {
    expect(() => loadEnv({})).toThrow(/Invalid environment configuration/);
    expect(() => loadEnv({ DATABASE_URL: baseEnv.DATABASE_URL })).toThrow();
  });

  it('rejects malformed urls, short secrets and bad booleans', () => {
    expect(() => loadEnv({ ...baseEnv, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /Invalid environment configuration/,
    );
    expect(() => loadEnv({ ...baseEnv, REDIS_URL: 'http://localhost:6379' })).toThrow();
    expect(() => loadEnv({ ...baseEnv, JWT_ACCESS_SECRET: 'too-short' })).toThrow();
    expect(() => loadEnv({ ...baseEnv, LOG_PRETTY: 'yes' })).toThrow();
    expect(() => loadEnv({ ...baseEnv, PORT: '0' })).toThrow();
  });

  it('requires explicit S3 credentials in production', () => {
    expect(() =>
      loadEnv({ ...baseEnv, NODE_ENV: 'production', S3_ACCESS_KEY_ID: 'minioadmin' }),
    ).toThrow(/S3 credentials must be set explicitly in production/);
  });
});
