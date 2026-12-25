import { describe, expect, it } from 'vitest';

import { requestContext, type RequestContextData } from './request-context';

describe('requestContext', () => {
  it('returns undefined outside of a request scope', () => {
    expect(requestContext.get()).toBeUndefined();
    expect(requestContext.requireRequestId()).toBe('no-request-context');
    expect(() => {
      requestContext.setUser('ignored');
    }).not.toThrow();
  });

  it('exposes the context inside a run scope and returns the callback result', () => {
    const context: RequestContextData = {
      requestId: 'req-1',
      startedAt: 1000,
      ip: '127.0.0.1',
      userAgent: 'vitest',
    };

    const result = requestContext.run(context, () => {
      expect(requestContext.get()).toBe(context);
      expect(requestContext.requireRequestId()).toBe('req-1');
      requestContext.setUser('user-1');
      return 'value';
    });

    expect(result).toBe('value');
    expect(context.userId).toBe('user-1');
    expect(requestContext.get()).toBeUndefined();
  });

  it('isolates nested and concurrent async scopes', async () => {
    const runOne = requestContext.run({ requestId: 'one', startedAt: 1 }, async () => {
      await Promise.resolve();
      return requestContext.get()?.requestId;
    });
    const runTwo = requestContext.run({ requestId: 'two', startedAt: 2 }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      requestContext.setUser('user-2');
      return { id: requestContext.get()?.requestId, user: requestContext.get()?.userId };
    });

    await expect(runOne).resolves.toBe('one');
    await expect(runTwo).resolves.toEqual({ id: 'two', user: 'user-2' });
  });

  it('clears the user when setUser receives undefined', () => {
    requestContext.run({ requestId: 'req-2', startedAt: 1, userId: 'u-1' }, () => {
      requestContext.setUser(undefined);
      expect(requestContext.get()?.userId).toBeUndefined();
    });
  });
});
