import { describe, expect, it } from 'vitest';

import { hashPassword, verifyPassword } from './password.helper';

describe('password helper', () => {
  it('hashes a password into a salted scrypt record', async () => {
    const hash = await hashPassword('Correct-Horse-1');

    expect(hash.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(hash).not.toContain('Correct-Horse-1');
    expect(hash.split('$')).toHaveLength(6);
  });

  it('produces different hashes for the same password', async () => {
    const first = await hashPassword('same-password');
    const second = await hashPassword('same-password');

    expect(first).not.toBe(second);
    await expect(verifyPassword('same-password', first)).resolves.toBe(true);
    await expect(verifyPassword('same-password', second)).resolves.toBe(true);
  });

  it('verifies the right password and rejects the wrong one', async () => {
    const hash = await hashPassword('S3cret-pass');

    await expect(verifyPassword('S3cret-pass', hash)).resolves.toBe(true);
    await expect(verifyPassword('s3cret-pass', hash)).resolves.toBe(false);
    await expect(verifyPassword('', hash)).resolves.toBe(false);
  });

  it('rejects malformed stored hashes without throwing', async () => {
    await expect(verifyPassword('x', '')).resolves.toBe(false);
    await expect(verifyPassword('x', 'plain-text')).resolves.toBe(false);
    await expect(verifyPassword('x', 'bcrypt$1$2$3$4$5')).resolves.toBe(false);
    await expect(verifyPassword('x', 'scrypt$0$8$1$c2FsdA$aGFzaA')).resolves.toBe(false);
    await expect(verifyPassword('x', 'scrypt$16384$x$1$c2FsdA$aGFzaA')).resolves.toBe(false);
    await expect(verifyPassword('x', 'scrypt$16384$8$1$c2FsdA')).resolves.toBe(false);
    await expect(verifyPassword('x', 'scrypt$16384$8$1$$')).resolves.toBe(false);
  });

  it('rejects a record whose hash was produced with different parameters', async () => {
    const hash = await hashPassword('params');
    const [prefix, cost, blockSize, parallelization, salt] = hash.split('$');
    const tampered = `${prefix}$${cost}$${blockSize}$${parallelization}$${salt}$${'A'.repeat(86)}`;

    await expect(verifyPassword('params', tampered)).resolves.toBe(false);
  });
});
