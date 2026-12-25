import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addMilliseconds,
  addSeconds,
  isExpired,
  nowUtc,
  startOfDayUtc,
  toIsoUtc,
  unixSeconds,
} from './date.helper';

describe('date helpers', () => {
  const fixedNow = new Date('2026-12-25T10:15:30.250Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the current time in UTC', () => {
    expect(nowUtc()).toEqual(fixedNow);
    expect(nowUtc().getTime()).toBe(fixedNow.getTime());
  });

  it('adds seconds and milliseconds without mutating the input', () => {
    const base = new Date('2026-01-01T00:00:00.000Z');
    const plusSeconds = addSeconds(base, 90);
    const plusMillis = addMilliseconds(base, 1500);

    expect(plusSeconds.toISOString()).toBe('2026-01-01T00:01:30.000Z');
    expect(plusMillis.toISOString()).toBe('2026-01-01T00:00:01.500Z');
    expect(base.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('converts to unix seconds and iso strings', () => {
    expect(unixSeconds(new Date('2026-01-01T00:00:00.999Z'))).toBe(1_767_225_600);
    expect(toIsoUtc(fixedNow)).toBe('2026-12-25T10:15:30.250Z');
  });

  it('detects expired timestamps inclusively', () => {
    expect(isExpired(new Date(fixedNow.getTime() - 1))).toBe(true);
    expect(isExpired(fixedNow)).toBe(true);
    expect(isExpired(new Date(fixedNow.getTime() + 1))).toBe(false);
    expect(
      isExpired(new Date('2020-01-01T00:00:00.000Z'), new Date('2019-01-01T00:00:00.000Z')),
    ).toBe(false);
  });

  it('computes the start of day in UTC', () => {
    expect(startOfDayUtc(fixedNow).toISOString()).toBe('2026-12-25T00:00:00.000Z');
    expect(startOfDayUtc(new Date('2026-12-31T23:59:59.999Z')).toISOString()).toBe(
      '2026-12-31T00:00:00.000Z',
    );
  });
});
