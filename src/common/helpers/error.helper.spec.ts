import { describe, expect, it } from 'vitest';

import { errorMessage } from './error.helper';

describe('errorMessage', () => {
  it('returns the message of Error instances', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
  });

  it('stringifies non-error values', () => {
    expect(errorMessage('plain failure')).toBe('plain failure');
    expect(errorMessage(42)).toBe('42');
    const missing: unknown = undefined;
    expect(errorMessage(missing)).toBe('undefined');
  });
});
