export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/** Narrow command surface the application relies on; satisfied by ioredis and FakeRedis. */
export interface RedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: (string | number)[]): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
  pttl(key: string): Promise<number>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  ping(): Promise<string>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  scan(cursor: string | number, ...args: (string | number)[]): Promise<[string, string[]]>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  quit(): Promise<'OK'>;
  disconnect(): void;
}
