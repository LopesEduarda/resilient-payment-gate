export const ACQUIRE_IDEMPOTENCY_SCRIPT = `
local key = KEYS[1]
local lockTtl = tonumber(ARGV[1])
local fingerprint = ARGV[2]
local now = ARGV[3]

local raw = redis.call('GET', key)

if raw then
  local data = cjson.decode(raw)

  if data.fingerprint ~= fingerprint then
    return cjson.encode({ outcome = 'FINGERPRINT_MISMATCH' })
  end

  if data.status == 'PROCESSING' then
    return cjson.encode({ outcome = 'IN_PROGRESS' })
  end

  if data.status == 'COMPLETED' or data.status == 'FAILED' then
    return cjson.encode({
      outcome = 'REPLAY',
      status = data.status,
      statusCode = data.statusCode,
      body = data.body
    })
  end
end

local record = cjson.encode({
  status = 'PROCESSING',
  fingerprint = fingerprint,
  createdAt = now
})

redis.call('SET', key, record, 'EX', lockTtl)
return cjson.encode({ outcome = 'ACQUIRED' })
`;

export const FINALIZE_IDEMPOTENCY_SCRIPT = `
local key = KEYS[1]
local ttl = tonumber(ARGV[1])
local payload = ARGV[2]
local fingerprint = ARGV[3]

local raw = redis.call('GET', key)
if not raw then
  return 0
end

local data = cjson.decode(raw)
if data.status ~= 'PROCESSING' or data.fingerprint ~= fingerprint then
  return 0
end

redis.call('SET', key, payload, 'EX', ttl)
return 1
`;

export const SLIDING_WINDOW_RATE_LIMIT_SCRIPT = `
local key = KEYS[1]
local windowMs = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local member = ARGV[3]

local time = redis.call('TIME')
local nowMs = (tonumber(time[1]) * 1000) + math.floor(tonumber(time[2]) / 1000)
local windowStart = nowMs - windowMs

redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)

local count = redis.call('ZCARD', key)

if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfterMs = windowMs

  if oldest[2] ~= nil then
    retryAfterMs = (tonumber(oldest[2]) + windowMs) - nowMs
    if retryAfterMs < 0 then
      retryAfterMs = 0
    end
  end

  local retryAfterSec = math.ceil(retryAfterMs / 1000)
  if retryAfterSec < 1 then
    retryAfterSec = 1
  end

  return { 0, limit, 0, retryAfterSec }
end

redis.call('ZADD', key, nowMs, member)
redis.call('PEXPIRE', key, windowMs)

local remaining = limit - (count + 1)
return { 1, limit, remaining, 0 }
`;
