import { describe, expect, it } from 'vitest';

import { AppError } from '@/common/errors/app-error';

import { signHmac } from './crypto.helper';
import {
  buildPageMeta,
  decodeCursor,
  DEFAULT_PAGE_LIMIT,
  encodeCursor,
  parsePageParams,
} from './pagination.helper';

const SECRET = 'cursor-secret-for-tests';

function expectInvalidCursor(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('INVALID_CURSOR');
    expect((error as AppError).status).toBe(400);
    return;
  }
  throw new Error('Expected cursor decoding to throw');
}

describe('parsePageParams', () => {
  it('applies defaults', () => {
    expect(parsePageParams({})).toEqual({ page: 1, limit: DEFAULT_PAGE_LIMIT, skip: 0 });
  });

  it('computes the offset for a page', () => {
    expect(parsePageParams({ page: 3, limit: 25 })).toEqual({ page: 3, limit: 25, skip: 50 });
  });

  it('rejects invalid page and limit values', () => {
    expect(() => parsePageParams({ page: 0 })).toThrow(AppError);
    expect(() => parsePageParams({ page: 1.5 })).toThrow(AppError);
    expect(() => parsePageParams({ limit: 0 })).toThrow(AppError);
    expect(() => parsePageParams({ limit: 101 })).toThrow(AppError);
    expect(() => parsePageParams({ limit: 11 }, 10)).toThrow(/between 1 and 10/);
  });
});

describe('buildPageMeta', () => {
  it('computes navigation flags across pages', () => {
    expect(buildPageMeta(45, { page: 1, limit: 20 })).toEqual({
      page: 1,
      limit: 20,
      total: 45,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(buildPageMeta(45, { page: 2, limit: 20 })).toMatchObject({
      hasNextPage: true,
      hasPreviousPage: true,
    });
    expect(buildPageMeta(45, { page: 3, limit: 20 })).toMatchObject({
      hasNextPage: false,
      hasPreviousPage: true,
    });
  });

  it('handles empty and single-page results', () => {
    expect(buildPageMeta(0, { page: 1, limit: 20 })).toMatchObject({
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(buildPageMeta(20, { page: 1, limit: 20 })).toMatchObject({
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  });
});

describe('cursor codec', () => {
  const payload = {
    createdAt: '2026-12-25T10:00:00.000Z',
    id: 'f1e2d3c4-0000-4000-8000-000000000001',
  };

  it('round-trips a cursor', () => {
    const cursor = encodeCursor(payload, SECRET);

    expect(cursor).not.toContain('f1e2d3c4');
    expect(decodeCursor(cursor, SECRET)).toEqual(payload);
  });

  it('rejects tampered payloads and wrong secrets', () => {
    const cursor = encodeCursor(payload, SECRET);
    const [body, signature] = cursor.split('.');
    const forgedBody = Buffer.from(
      JSON.stringify({ ...payload, id: 'forged-id' }),
      'utf8',
    ).toString('base64url');

    expectInvalidCursor(() => decodeCursor(`${forgedBody}.${signature ?? ''}`, SECRET));
    expectInvalidCursor(() => decodeCursor(`x${body ?? ''}.${signature ?? ''}`, SECRET));
    expectInvalidCursor(() => decodeCursor(cursor, 'another-secret'));
  });

  it('rejects malformed cursor shapes', () => {
    expectInvalidCursor(() => decodeCursor('', SECRET));
    expectInvalidCursor(() => decodeCursor('no-dot', SECRET));
    expectInvalidCursor(() => decodeCursor('a.b.c', SECRET));
    expectInvalidCursor(() => decodeCursor(`${encodeCursor(payload, SECRET)}.extra`, SECRET));
  });

  it('rejects correctly signed cursors with invalid payloads', () => {
    const signedRaw = (rawBody: string): string => `${rawBody}.${signHmac(SECRET, rawBody)}`;
    const signed = (value: unknown): string =>
      signedRaw(Buffer.from(JSON.stringify(value), 'utf8').toString('base64url'));

    expectInvalidCursor(() => decodeCursor(signed({ createdAt: 'not-a-date', id: 'x' }), SECRET));
    expectInvalidCursor(() =>
      decodeCursor(signed({ createdAt: payload.createdAt, id: '' }), SECRET),
    );
    expectInvalidCursor(() => decodeCursor(signed({ createdAt: payload.createdAt }), SECRET));
    expectInvalidCursor(() => decodeCursor(signed('just a string'), SECRET));
    expectInvalidCursor(() => decodeCursor(signed(null), SECRET));
    expectInvalidCursor(() =>
      decodeCursor(signedRaw(Buffer.from('{not json', 'utf8').toString('base64url')), SECRET),
    );
  });
});
