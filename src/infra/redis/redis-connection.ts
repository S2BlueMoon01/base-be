export interface RedisConnectionOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db: number;
  tls?: Record<string, never>;
}

const DEFAULT_REDIS_PORT = 6379;

export function redisConnectionFromUrl(url: string): RedisConnectionOptions {
  const parsed = new URL(url);
  const db = Number.parseInt(parsed.pathname.replace(/^\//, ''), 10);
  const options: RedisConnectionOptions = {
    host: parsed.hostname,
    port: parsed.port === '' ? DEFAULT_REDIS_PORT : Number.parseInt(parsed.port, 10),
    db: Number.isNaN(db) ? 0 : db,
  };
  if (parsed.username !== '') {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password !== '') {
    options.password = decodeURIComponent(parsed.password);
  }
  if (parsed.protocol === 'rediss:') {
    options.tls = {};
  }
  return options;
}
