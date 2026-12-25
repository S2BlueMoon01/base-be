import type { AuthResult } from '@/modules/auth';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';

type InjectResponse = Awaited<ReturnType<NestFastifyApplication['inject']>>;

export interface ApiEnvelope<T> {
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

export function header(response: InjectResponse, name: string): string | undefined {
  const value = response.headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0];
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return value;
}

export async function loginAs(
  app: NestFastifyApplication,
  email: string,
  password: string,
): Promise<AuthResult> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });
  if (response.statusCode !== 200) {
    throw new Error(`Login failed (${response.statusCode}): ${response.body}`);
  }
  return response.json<ApiEnvelope<AuthResult>>().data;
}
