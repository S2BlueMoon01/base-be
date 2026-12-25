import { z } from 'zod';

import { sha256Hex } from '@/common/helpers/crypto.helper';

const booleanString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const csvList = z
  .string()
  .default('http://localhost:5173')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    HOST: z.string().min(1).default('0.0.0.0'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    LOG_PRETTY: booleanString,

    DATABASE_URL: z
      .string()
      .refine((value) => /^postgres(ql)?:\/\//.test(value), 'must be a postgres connection string'),
    REDIS_URL: z.string().refine((value) => /^rediss?:\/\//.test(value), 'must be a redis url'),

    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ACCESS_TTL_SEC: z.coerce.number().int().positive().default(900),
    JWT_REFRESH_TTL_SEC: z.coerce.number().int().positive().default(2_592_000),
    JWT_ISSUER: z.string().min(1).default('base-be'),
    JWT_AUDIENCE: z.string().min(1).default('base-be-api'),
    CURSOR_SECRET: z.string().min(16).optional(),

    CACHE_PREFIX: z.string().min(1).default('base-be'),
    CACHE_TTL_SEC: z.coerce.number().int().positive().default(30),
    PERMISSIONS_CACHE_TTL_SEC: z.coerce.number().int().positive().default(60),
    IDEMPOTENCY_TTL_SEC: z.coerce.number().int().positive().default(86_400),
    IDEMPOTENCY_LOCK_TTL_SEC: z.coerce.number().int().positive().default(60),

    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
    RATE_LIMIT_WINDOW_SEC: z.coerce.number().int().positive().default(60),
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(10),
    RATE_LIMIT_AUTH_WINDOW_SEC: z.coerce.number().int().positive().default(60),

    CORS_ORIGINS: csvList,
    TRUST_PROXY: booleanString,
    SWAGGER_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    METRICS_TOKEN: z.string().min(16).optional(),

    MAIL_TRANSPORT: z.enum(['smtp', 'json']).default('smtp'),
    MAIL_HOST: z.string().min(1).default('localhost'),
    MAIL_PORT: z.coerce.number().int().min(1).max(65_535).default(1025),
    MAIL_SECURE: booleanString,
    MAIL_USER: z.string().optional(),
    MAIL_PASSWORD: z.string().optional(),
    MAIL_FROM: z.string().min(1).default('Base BE <no-reply@base-be.local>'),

    S3_ENDPOINT: z.url().default('http://localhost:9000'),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_ACCESS_KEY_ID: z.string().min(1).default('minioadmin'),
    S3_SECRET_ACCESS_KEY: z.string().min(1).default('minioadmin'),
    S3_BUCKET: z.string().min(1).default('base-be-files'),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    S3_PRESIGN_EXPIRES_SEC: z.coerce.number().int().positive().default(300),
    MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(10_485_760),

    SEED_ADMIN_EMAIL: z.email().default('admin@example.com'),
    SEED_ADMIN_PASSWORD: z.string().min(8).optional(),
    SEED_USER_EMAIL: z.email().default('user@example.com'),
    SEED_USER_PASSWORD: z.string().min(8).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') {
      return;
    }
    if (env.S3_ACCESS_KEY_ID === 'minioadmin' || env.S3_SECRET_ACCESS_KEY === 'minioadmin') {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_ACCESS_KEY_ID'],
        message: 'S3 credentials must be set explicitly in production',
      });
    }
  });

type ParsedEnv = z.infer<typeof envSchema>;

export type AppEnv = Omit<ParsedEnv, 'CURSOR_SECRET'> & { CURSOR_SECRET: string };

export type EnvSource = Record<string, string | undefined>;

export function loadEnv(source: EnvSource = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const env = parsed.data;
  return {
    ...env,
    CURSOR_SECRET: env.CURSOR_SECRET ?? sha256Hex(`${env.JWT_ACCESS_SECRET}:cursor`),
  };
}

export const APP_ENV = Symbol('APP_ENV');
