export interface RetryInfo {
  attempt: number;
  delayMs: number;
  error: unknown;
}

export interface RetryOptions {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
  jitter?: number;
  isRetryable?: (error: unknown, attempt: number) => boolean;
  onRetry?: (info: RetryInfo) => void;
  random?: () => number;
  sleep?: (delayMs: number) => Promise<void>;
}

export interface BackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
  jitter?: number;
  random?: () => number;
}

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 100;
const DEFAULT_MAX_DELAY_MS = 5000;
const DEFAULT_FACTOR = 2;
const DEFAULT_JITTER = 0.1;

function defaultSleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

export function computeBackoffDelay(attempt: number, options: BackoffOptions = {}): number {
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const factor = options.factor ?? DEFAULT_FACTOR;
  const jitter = options.jitter ?? DEFAULT_JITTER;
  const random = options.random ?? Math.random;

  const exponential = baseDelayMs * factor ** Math.max(0, attempt - 1);
  const capped = Math.min(exponential, maxDelayMs);
  const jittered = capped + random() * jitter * capped;
  return Math.min(maxDelayMs, Math.round(jittered));
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS);
  const sleep = options.sleep ?? defaultSleep;
  const isRetryable = options.isRetryable ?? (() => true);

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      const canRetry = attempt < attempts && isRetryable(error, attempt);
      if (!canRetry) {
        throw error;
      }
      const delayMs = computeBackoffDelay(attempt, options);
      options.onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }
}
