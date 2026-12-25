export const LOCK_EXTEND_SCRIPT = `
-- lock:extend
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0
`;

export const LOCK_RELEASE_SCRIPT = `
-- lock:release
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

export const RATE_LIMIT_SCRIPT = `
-- rate-limit:consume
local current = redis.call('incr', KEYS[1])
if current == 1 then
  redis.call('pexpire', KEYS[1], ARGV[1])
end
return { current, redis.call('pttl', KEYS[1]) }
`;

export const IDEMPOTENCY_COMPLETE_SCRIPT = `
-- idem:complete
if redis.call('get', KEYS[1]) == ARGV[1] then
  redis.call('set', KEYS[1], ARGV[2], 'PX', ARGV[3])
  return 1
end
return 0
`;

export const IDEMPOTENCY_ABORT_SCRIPT = `
-- idem:abort
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;
