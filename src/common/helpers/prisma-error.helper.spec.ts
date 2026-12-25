import { describe, expect, it } from 'vitest';

import { prismaErrorCode } from './prisma-error.helper';

describe('prismaErrorCode', () => {
  it('returns the code for known Prisma request errors', () => {
    const error = Object.assign(new Error('dup'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
    });
    expect(prismaErrorCode(error)).toBe('P2002');
  });

  it('returns undefined for unrelated errors and values', () => {
    expect(prismaErrorCode(new Error('boom'))).toBeUndefined();
    expect(prismaErrorCode({ name: 'PrismaClientKnownRequestError', code: 42 })).toBeUndefined();
    expect(prismaErrorCode(null)).toBeUndefined();
    const missing: unknown = undefined;
    expect(prismaErrorCode(missing)).toBeUndefined();
  });
});
