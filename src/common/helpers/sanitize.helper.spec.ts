import { describe, expect, it } from 'vitest';

import {
  escapeHtml,
  normalizeEmail,
  redactSensitive,
  sanitizeFilename,
  stripControlCharacters,
} from './sanitize.helper';

describe('escapeHtml', () => {
  it('escapes all HTML-sensitive characters', () => {
    expect(escapeHtml('<script>alert("x" & \'y\')</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
    );
    expect(escapeHtml('plain text')).toBe('plain text');
  });
});

describe('stripControlCharacters', () => {
  it('removes C0 control characters and DEL but keeps printable text', () => {
    expect(stripControlCharacters('a\u0000b\nc\u007Fd')).toBe('abcd');
    expect(stripControlCharacters('normal text 123')).toBe('normal text 123');
  });
});

describe('sanitizeFilename', () => {
  it('strips directory traversal and unsafe characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename(String.raw`C:\Users\admin\secret.txt`)).toBe('secret.txt');
    expect(sanitizeFilename('report (final).pdf')).toBe('report (final).pdf');
    expect(sanitizeFilename('evil\u0000name<script>.png')).toBe('evilname_script_.png');
    expect(sanitizeFilename('..hidden')).toBe('hidden');
  });

  it('falls back to a default name and caps the length', () => {
    expect(sanitizeFilename('')).toBe('file');
    expect(sanitizeFilename('...')).toBe('file');
    expect(sanitizeFilename('///')).toBe('file');
    expect(sanitizeFilename('a'.repeat(500))).toHaveLength(200);
  });
});

describe('normalizeEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail('  Admin@Example.COM ')).toBe('admin@example.com');
  });
});

describe('redactSensitive', () => {
  it('redacts sensitive keys recursively at any casing', () => {
    const input = {
      email: 'a@b.c',
      password: 'p',
      nested: {
        refreshToken: 'r',
        tokenHash: 'h',
        apiKey: 'k',
        safe: 'ok',
        list: [{ secret: 's', name: 'n' }],
      },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };

    const output = redactSensitive(input);

    expect(output).toEqual({
      email: 'a@b.c',
      password: '[REDACTED]',
      nested: {
        refreshToken: '[REDACTED]',
        tokenHash: '[REDACTED]',
        apiKey: '[REDACTED]',
        safe: 'ok',
        list: [{ secret: '[REDACTED]', name: 'n' }],
      },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(input.password).toBe('p');
  });

  it('truncates beyond the maximum depth and passes primitives through', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 'too deep' } } } } } } };

    expect(redactSensitive(deep)).toEqual({
      a: { b: { c: { d: { e: { f: '[TRUNCATED]' } } } } },
    });
    expect(redactSensitive('text')).toBe('text');
    expect(redactSensitive(42)).toBe(42);
    expect(redactSensitive(null)).toBeNull();
  });
});
