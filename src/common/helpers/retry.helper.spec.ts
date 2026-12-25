import { afterEach, describe, expect, it, vi } from 'vitest';

import { computeBackoffDelay, withRetry, type RetryInfo } from './retry.helper';

describe('computeBackoffDelay', () => {
  it('grows exponentially and is capped at maxDelayMs', () => {
    const options = { baseDelayMs: 100, maxDelayMs: 350, factor: 2, jitter: 0, random: () => 0.5 };

    expect(computeBackoffDelay(1, options)).toBe(100);
    expect(computeBackoffDelay(2, options)).toBe(200);
    expect(computeBackoffDelay(3, options)).toBe(350);
    expect(computeBackoffDelay(10, options)).toBe(350);
  });

  it('applies jitter proportionally and never exceeds the cap', () => {
    const base = { baseDelayMs: 100, maxDelayMs: 1000, factor: 2, jitter: 0.5 };

    expect(computeBackoffDelay(1, { ...base, random: () => 0 })).toBe(100);
    expect(computeBackoffDelay(1, { ...base, random: () => 1 })).toBe(150);
    expect(computeBackoffDelay(1, { ...base, random: () => 0.5 })).toBe(125);
    expect(computeBackoffDelay(5, { ...base, random: () => 1 })).toBe(1000);
  });

  it('uses sane defaults', () => {
    const delay = computeBackoffDelay(1, { jitter: 0 });

    expect(delay).toBe(100);
    expect(computeBackoffDelay(0)).toBeGreaterThan(0);
  });
});

describe('withRetry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the first successful result without sleeping', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const operation = vi.fn(async () => 'done');

    await expect(withRetry(operation, { sleep })).resolves.toBe('done');
    expect(operation).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries transient failures with backoff and reports retries', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const retries: RetryInfo[] = [];
    let calls = 0;
    const operation = vi.fn(async () => {
      calls += 1;
      if (calls < 3) {
        throw new Error(`failure-${calls}`);
      }
      return 'recovered';
    });

    const result = await withRetry(operation, {
      attempts: 3,
      baseDelayMs: 50,
      jitter: 0,
      sleep,
      onRetry: (info) => retries.push(info),
    });

    expect(result).toBe('recovered');
    expect(operation).toHaveBeenCalledTimes(3);
    expect(operation).toHaveBeenNthCalledWith(1, 1);
    expect(operation).toHaveBeenNthCalledWith(3, 3);
    expect(sleep.mock.calls).toEqual([[50], [100]]);
    expect(retries).toHaveLength(2);
    expect(retries[0]).toMatchObject({ attempt: 1, delayMs: 50 });
    expect((retries[1]?.error as Error).message).toBe('failure-2');
  });

  it('rethrows the last error once attempts are exhausted', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const operation = vi.fn(async (attempt: number) => {
      throw new Error(`attempt-${attempt}`);
    });

    await expect(withRetry(operation, { attempts: 2, jitter: 0, sleep })).rejects.toThrow(
      'attempt-2',
    );
    expect(operation).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('stops immediately for non-retryable errors', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const operation = vi.fn(async () => {
      throw new TypeError('fatal');
    });

    await expect(
      withRetry(operation, {
        attempts: 5,
        sleep,
        isRetryable: (error) => !(error instanceof TypeError),
      }),
    ).rejects.toThrow('fatal');
    expect(operation).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('runs at most one attempt when attempts is 1', async () => {
    const operation = vi.fn(async () => {
      throw new Error('single');
    });

    await expect(withRetry(operation, { attempts: 1 })).rejects.toThrow('single');
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('waits with real timers by default', async () => {
    vi.useFakeTimers();
    const operation = vi
      .fn<(attempt: number) => Promise<string>>()
      .mockRejectedValueOnce(new Error('flaky'))
      .mockResolvedValueOnce('ok');

    const pending = withRetry(operation, { attempts: 2, baseDelayMs: 1000, jitter: 0 });
    await vi.advanceTimersByTimeAsync(999);
    expect(operation).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe('ok');
    expect(operation).toHaveBeenCalledTimes(2);
  });
});
