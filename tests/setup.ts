process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
process.env.RATE_LIMIT_MAX ??= '1000';
process.env.RATE_LIMIT_WINDOW_MS ??= '60000';
process.env.RATE_LIMIT_FAIL_OPEN ??= 'false';
process.env.IDEMPOTENCY_TTL_SECONDS ??= '86400';
process.env.IDEMPOTENCY_LOCK_TTL_SECONDS ??= '30';
