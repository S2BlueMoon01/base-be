import { describe, expect, it } from 'vitest';

import { redisConnectionFromUrl } from './redis-connection';

describe('redisConnectionFromUrl', () => {
  it('parses host, port, password and db from a redis url', () => {
    expect(redisConnectionFromUrl('redis://:secret@localhost:6380/2')).toEqual({
      host: 'localhost',
      port: 6380,
      password: 'secret',
      db: 2,
    });
  });

  it('applies defaults for missing port, db and credentials', () => {
    expect(redisConnectionFromUrl('redis://cache.internal')).toEqual({
      host: 'cache.internal',
      port: 6379,
      db: 0,
    });
  });

  it('keeps username, decodes escaped credentials and enables tls for rediss', () => {
    expect(redisConnectionFromUrl('rediss://app:p%40ss@redis.example.com:6380/1')).toEqual({
      host: 'redis.example.com',
      port: 6380,
      username: 'app',
      password: 'p@ss',
      db: 1,
      tls: {},
    });
  });

  it('falls back to db 0 when the path is not numeric', () => {
    expect(redisConnectionFromUrl('redis://localhost/not-a-db')).toMatchObject({ db: 0 });
  });
});
