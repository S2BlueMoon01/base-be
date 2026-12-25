import { describe, expect, it } from 'vitest';

import {
  fingerprint,
  randomToken,
  randomUuid,
  sha256Hex,
  signHmac,
  stableStringify,
  timingSafeEqual,
  verifyHmac,
} from './crypto.helper';

describe('crypto helpers', () => {
  it('computes a stable sha256 hex digest', () => {
    expect(sha256Hex('hello')).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
    expect(sha256Hex(Buffer.from('hello'))).toBe(sha256Hex('hello'));
    expect(sha256Hex('hello')).not.toBe(sha256Hex('hello!'));
  });

  it('generates random tokens and uuids', () => {
    const first = randomToken();
    const second = randomToken();
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(randomToken(16).length).toBeLessThan(first.length);
    expect(randomUuid()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(randomUuid()).not.toBe(randomUuid());
  });

  it('compares strings in a timing-safe way', () => {
    expect(timingSafeEqual('same-value', 'same-value')).toBe(true);
    expect(timingSafeEqual('same-value', 'other-value')).toBe(false);
    expect(timingSafeEqual('short', 'longer-string')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
  });

  it('signs and verifies HMAC signatures', () => {
    const signature = signHmac('secret-key', 'payload');

    expect(verifyHmac('secret-key', 'payload', signature)).toBe(true);
    expect(verifyHmac('secret-key', 'tampered', signature)).toBe(false);
    expect(verifyHmac('another-key', 'payload', signature)).toBe(false);
    expect(verifyHmac('secret-key', 'payload', 'not-a-signature')).toBe(false);
  });

  it('stringifies objects deterministically', () => {
    expect(stableStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(stableStringify({ a: 2, b: 1 })).toBe(stableStringify({ b: 1, a: 2 }));
    expect(stableStringify({ a: undefined, b: [1, { d: 4, c: 3 }] })).toBe(
      '{"b":[1,{"c":3,"d":4}]}',
    );
    expect(stableStringify(null)).toBe('null');
    expect(stableStringify('text')).toBe('"text"');
    const missing: unknown = undefined;
    expect(stableStringify(missing)).toBe('null');
    expect(stableStringify(7)).toBe('7');
  });

  it('produces order-independent fingerprints', () => {
    expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }));
    expect(fingerprint({ a: 1, b: 2 })).not.toBe(fingerprint({ a: 1, b: 3 }));
    expect(fingerprint({ a: 1 })).toMatch(/^[a-f\d]{64}$/);
  });
});
