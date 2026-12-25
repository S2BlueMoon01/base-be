import { describe, expect, it } from 'vitest';

import { err, isErr, isOk, mapResult, ok, safeJsonParse, unwrapOr } from './result.helper';

describe('result helpers', () => {
  it('constructs ok and err values', () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
    expect(err('boom')).toEqual({ ok: false, error: 'boom' });
  });

  it('narrows with isOk and isErr', () => {
    const success = ok('value');
    const failure = err(new Error('failed'));

    expect(isOk(success)).toBe(true);
    expect(isErr(success)).toBe(false);
    expect(isOk(failure)).toBe(false);
    expect(isErr(failure)).toBe(true);
  });

  it('maps only the ok branch', () => {
    expect(mapResult(ok(2), (value) => value * 10)).toEqual({ ok: true, value: 20 });
    expect(mapResult(err('bad'), (value: number) => value * 10)).toEqual({
      ok: false,
      error: 'bad',
    });
  });

  it('unwraps with a fallback', () => {
    expect(unwrapOr(ok('present'), 'fallback')).toBe('present');
    expect(unwrapOr(err('missing'), 'fallback')).toBe('fallback');
  });

  it('parses JSON safely', () => {
    expect(safeJsonParse('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(safeJsonParse<{ a: number }>('[1,2]').ok).toBe(true);
    expect(safeJsonParse('{broken')).toEqual({ ok: false, error: 'INVALID_JSON' });
    expect(safeJsonParse('')).toEqual({ ok: false, error: 'INVALID_JSON' });
  });
});
