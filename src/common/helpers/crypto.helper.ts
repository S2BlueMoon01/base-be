import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual as nodeTimingSafeEqual,
} from 'node:crypto';

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function randomToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function randomUuid(): string {
  return randomUUID();
}

export function timingSafeEqual(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a).digest();
  const digestB = createHash('sha256').update(b).digest();
  return nodeTimingSafeEqual(digestA, digestB) && a.length === b.length;
}

export function signHmac(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

export function verifyHmac(secret: string, data: string, signature: string): boolean {
  const expected = signHmac(secret, data);
  return timingSafeEqual(expected, signature);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return JSON.stringify(value);
    }
    return 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue)}`);
  return `{${entries.join(',')}}`;
}

export function fingerprint(value: unknown): string {
  return sha256Hex(stableStringify(value));
}
