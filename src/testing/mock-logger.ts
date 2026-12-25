import { vi, type Mock } from 'vitest';

import type { AppLogger } from '@/common/logger/app-logger';

interface RecordedLog {
  level: 'debug' | 'info' | 'warn' | 'error';
  meta: Record<string, unknown>;
  message: string;
}

export interface MockLogger extends AppLogger {
  debug: Mock<AppLogger['debug']>;
  info: Mock<AppLogger['info']>;
  warn: Mock<AppLogger['warn']>;
  error: Mock<AppLogger['error']>;
  entries: RecordedLog[];
}

export function createMockLogger(): MockLogger {
  const entries: RecordedLog[] = [];
  const record =
    (level: RecordedLog['level']) =>
    (meta: Record<string, unknown>, message: string): void => {
      entries.push({ level, meta, message });
    };
  return {
    entries,
    debug: vi.fn(record('debug')),
    info: vi.fn(record('info')),
    warn: vi.fn(record('warn')),
    error: vi.fn(record('error')),
  };
}
