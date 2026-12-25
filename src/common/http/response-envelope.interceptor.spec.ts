import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { envelope } from './api-envelope';
import { ResponseEnvelopeInterceptor, toEnvelopeBody } from './response-envelope.interceptor';

import type { CallHandler, ExecutionContext } from '@nestjs/common';

describe('toEnvelopeBody', () => {
  it('wraps plain values in a data envelope', () => {
    expect(toEnvelopeBody({ id: 1 })).toEqual({ data: { id: 1 } });
    expect(toEnvelopeBody([1, 2])).toEqual({ data: [1, 2] });
    expect(toEnvelopeBody('text')).toEqual({ data: 'text' });
  });

  it('keeps meta when returning an ApiEnvelope', () => {
    expect(toEnvelopeBody(envelope([1], { total: 1 }))).toEqual({
      data: [1],
      meta: { total: 1 },
    });
    expect(toEnvelopeBody(envelope(null))).toEqual({ data: null });
  });

  it('passes through empty responses so 204 handlers send no body', () => {
    expect(toEnvelopeBody()).toBeUndefined();
    expect(toEnvelopeBody(null)).toBeNull();
  });
});

describe('ResponseEnvelopeInterceptor', () => {
  it('maps handler results through the envelope rules', async () => {
    const interceptor = new ResponseEnvelopeInterceptor();
    const next: CallHandler = { handle: () => of({ ok: true }) };

    const result = await firstValueFrom(interceptor.intercept({} as ExecutionContext, next));

    expect(result).toEqual({ data: { ok: true } });
  });

  it('leaves void handler results untouched', async () => {
    const interceptor = new ResponseEnvelopeInterceptor();
    const next: CallHandler = {
      handle: () => {
        const empty: unknown = undefined;
        return of(empty);
      },
    };

    const result = await firstValueFrom(interceptor.intercept({} as ExecutionContext, next));

    expect(result).toBeUndefined();
  });
});
