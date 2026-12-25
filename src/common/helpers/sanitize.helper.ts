const SENSITIVE_KEY_PATTERN =
  /pass(word)?|secret|token|authorization|cookie|api[-_]?key|credential/i;

const REDACTED = '[REDACTED]';
const TRUNCATED = '[TRUNCATED]';
const MAX_REDACT_DEPTH = 5;
const MAX_FILENAME_LENGTH = 200;

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function stripControlCharacters(value: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are the target here.
  return value.replaceAll(/[\u0000-\u001F\u007F]/g, '');
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = stripControlCharacters(base)
    .replaceAll(/[^A-Za-z0-9._() -]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, MAX_FILENAME_LENGTH);
  return cleaned.length > 0 ? cleaned : 'file';
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > MAX_REDACT_DEPTH) {
    return TRUNCATED;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (value instanceof Date) {
    return value;
  }
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      output[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : redactValue(entry, depth + 1);
    }
    return output;
  }
  return value;
}

export function redactSensitive<T>(value: T, depth = 0): T {
  return redactValue(value, depth) as T;
}
