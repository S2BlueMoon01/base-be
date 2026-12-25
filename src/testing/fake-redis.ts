export interface FakeRedisOptions {
  unavailable?: boolean;
}

interface Entry {
  value: string;
  expiresAt: number | null;
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
}

function globToRegExp(pattern: string): RegExp {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] ?? '';
    if (char === '\\' && index + 1 < pattern.length) {
      source += escapeRegExp(pattern[index + 1] ?? '');
      index += 1;
    } else if (char === '*') {
      source += '.*';
    } else if (char === '?') {
      source += '.';
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`^${source}$`);
}

export class FakeRedis {
  private readonly store = new Map<string, Entry>();
  private unavailable: boolean;

  constructor(options: FakeRedisOptions = {}) {
    this.unavailable = options.unavailable ?? false;
  }

  setUnavailable(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  clear(): void {
    this.store.clear();
  }

  peek(key: string): string | undefined {
    return this.read(key)?.value;
  }

  keys(): string[] {
    this.purgeExpired();
    return [...this.store.keys()];
  }

  on(_event: string, _listener: (...args: unknown[]) => void): this {
    return this;
  }

  async get(key: string): Promise<string | null> {
    this.ensureAvailable();
    return this.read(key)?.value ?? null;
  }

  async set(key: string, value: string, ...args: (string | number)[]): Promise<'OK' | null> {
    this.ensureAvailable();
    let mode: 'PX' | 'EX' | undefined;
    let ttl: number | undefined;
    let nx = false;
    for (let index = 0; index < args.length; index += 1) {
      const token = String(args[index]).toUpperCase();
      if (token === 'PX' || token === 'EX') {
        mode = token;
        ttl = Number(args[index + 1]);
        index += 1;
      } else if (token === 'NX') {
        nx = true;
      }
    }
    if (nx && this.read(key) !== undefined) {
      return null;
    }
    const multiplier = mode === 'EX' ? 1000 : 1;
    const expiresAt =
      mode === undefined || ttl === undefined ? null : Date.now() + ttl * multiplier;
    this.store.set(key, { value, expiresAt });
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    this.ensureAvailable();
    let removed = 0;
    for (const key of keys) {
      if (this.read(key) !== undefined) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  async pttl(key: string): Promise<number> {
    this.ensureAvailable();
    const entry = this.read(key);
    if (entry === undefined) {
      return -2;
    }
    if (entry.expiresAt === null) {
      return -1;
    }
    return Math.max(0, entry.expiresAt - Date.now());
  }

  async pexpire(key: string, milliseconds: number): Promise<number> {
    this.ensureAvailable();
    const entry = this.read(key);
    if (entry === undefined) {
      return 0;
    }
    entry.expiresAt = Date.now() + milliseconds;
    return 1;
  }

  async ping(): Promise<string> {
    this.ensureAvailable();
    return 'PONG';
  }

  async scan(_cursor: string | number, ...args: (string | number)[]): Promise<[string, string[]]> {
    this.ensureAvailable();
    const matchIndex = args.findIndex((arg) => String(arg).toUpperCase() === 'MATCH');
    const pattern = matchIndex === -1 ? '*' : String(args[matchIndex + 1] ?? '*');
    const matcher = globToRegExp(pattern);
    this.purgeExpired();
    const keys = [...this.store.keys()].filter((key) => matcher.test(key));
    return ['0', keys];
  }

  async eval(script: string, _numKeys: number, ...args: (string | number)[]): Promise<unknown> {
    this.ensureAvailable();
    if (script.includes('lock:extend')) {
      return this.evalLockExtend(String(args[0]), String(args[1]), Number(args[2]));
    }
    if (script.includes('lock:release')) {
      return this.evalRelease(String(args[0]), String(args[1]));
    }
    if (script.includes('rate-limit:consume')) {
      return this.evalRateLimit(String(args[0]), Number(args[1]));
    }
    if (script.includes('idem:complete')) {
      return this.evalIdemComplete(
        String(args[0]),
        String(args[1]),
        String(args[2]),
        Number(args[3]),
      );
    }
    if (script.includes('idem:abort')) {
      return this.evalRelease(String(args[0]), String(args[1]));
    }
    throw new Error('FakeRedis does not implement this script');
  }

  async quit(): Promise<'OK'> {
    return 'OK';
  }

  disconnect(): void {
    // no-op
  }

  private evalLockExtend(key: string, lockValue: string, ttlMs: number): number {
    const entry = this.read(key);
    if (entry?.value !== lockValue) {
      return 0;
    }
    entry.expiresAt = Date.now() + ttlMs;
    return 1;
  }

  private evalRelease(key: string, lockValue: string): number {
    const entry = this.read(key);
    if (entry?.value !== lockValue) {
      return 0;
    }
    this.store.delete(key);
    return 1;
  }

  private evalRateLimit(key: string, windowMs: number): [number, number] {
    const entry = this.read(key);
    const count = entry === undefined ? 1 : Number(entry.value) + 1;
    const expiresAt =
      entry === undefined || entry.expiresAt === null ? Date.now() + windowMs : entry.expiresAt;
    this.store.set(key, { value: String(count), expiresAt });
    return [count, Math.max(0, expiresAt - Date.now())];
  }

  private evalIdemComplete(key: string, lockValue: string, value: string, ttlMs: number): number {
    const entry = this.read(key);
    if (entry?.value !== lockValue) {
      return 0;
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
    return 1;
  }

  private ensureAvailable(): void {
    if (this.unavailable) {
      throw new Error('FakeRedis is unavailable');
    }
  }

  private read(key: string): Entry | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  private purgeExpired(): void {
    for (const key of this.store.keys()) {
      this.read(key);
    }
  }
}
