import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';

import { signHmac, verifyHmac } from './crypto.helper';
import { safeJsonParse } from './result.helper';

export const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 100;

export interface PageParams {
  page: number;
  limit: number;
  skip: number;
}

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface CursorPayload {
  createdAt: string;
  id: string;
}

function invalidCursor(): AppError {
  return AppError.badRequest(ERROR_CODES.INVALID_CURSOR, 'Invalid pagination cursor');
}

export function parsePageParams(
  input: { page?: number; limit?: number },
  maxLimit = MAX_PAGE_LIMIT,
): PageParams {
  const page = input.page ?? 1;
  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  if (!Number.isInteger(page) || page < 1) {
    throw AppError.badRequest(ERROR_CODES.BAD_REQUEST, 'page must be an integer >= 1');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw AppError.badRequest(
      ERROR_CODES.BAD_REQUEST,
      `limit must be an integer between 1 and ${maxLimit}`,
    );
  }
  return { page, limit, skip: (page - 1) * limit };
}

export function buildPageMeta(total: number, params: Pick<PageParams, 'page' | 'limit'>): PageMeta {
  const totalPages = total === 0 ? 0 : Math.ceil(total / params.limit);
  return {
    page: params.page,
    limit: params.limit,
    total,
    totalPages,
    hasNextPage: params.page < totalPages,
    hasPreviousPage: params.page > 1 && totalPages > 0,
  };
}

export function encodeCursor(payload: CursorPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signHmac(secret, body);
  return `${body}.${signature}`;
}

export function decodeCursor(cursor: string, secret: string): CursorPayload {
  const segments = cursor.split('.');
  const [body, signature] = segments;
  if (segments.length !== 2 || body === undefined || signature === undefined) {
    throw invalidCursor();
  }
  if (!verifyHmac(secret, body, signature)) {
    throw invalidCursor();
  }
  const parsed = safeJsonParse(Buffer.from(body, 'base64url').toString('utf8'));
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) {
    throw invalidCursor();
  }
  const record = parsed.value as Record<string, unknown>;
  const { createdAt, id } = record;
  if (
    typeof createdAt !== 'string' ||
    Number.isNaN(Date.parse(createdAt)) ||
    typeof id !== 'string' ||
    id.length === 0
  ) {
    throw invalidCursor();
  }
  return { createdAt, id };
}
