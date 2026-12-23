import { z } from 'zod';

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),
  IDEMPOTENCY_LOCK_TTL_SECONDS: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_FAIL_OPEN: booleanFromEnv.default(true),
  PAYMENT_PROCESSING_DELAY_MS: z.coerce.number().int().nonnegative().default(0),
});

export type AppConfig = {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  redisUrl: string;
  idempotencyTtlSeconds: number;
  idempotencyLockTtlSeconds: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  rateLimitFailOpen: boolean;
  paymentProcessingDelayMs: number;
};

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const parsed = envSchema.parse(process.env);

  return {
    nodeEnv: overrides.nodeEnv ?? parsed.NODE_ENV,
    host: overrides.host ?? parsed.HOST,
    port: overrides.port ?? parsed.PORT,
    logLevel: overrides.logLevel ?? parsed.LOG_LEVEL,
    redisUrl: overrides.redisUrl ?? parsed.REDIS_URL,
    idempotencyTtlSeconds: overrides.idempotencyTtlSeconds ?? parsed.IDEMPOTENCY_TTL_SECONDS,
    idempotencyLockTtlSeconds:
      overrides.idempotencyLockTtlSeconds ?? parsed.IDEMPOTENCY_LOCK_TTL_SECONDS,
    rateLimitMax: overrides.rateLimitMax ?? parsed.RATE_LIMIT_MAX,
    rateLimitWindowMs: overrides.rateLimitWindowMs ?? parsed.RATE_LIMIT_WINDOW_MS,
    rateLimitFailOpen: overrides.rateLimitFailOpen ?? parsed.RATE_LIMIT_FAIL_OPEN,
    paymentProcessingDelayMs:
      overrides.paymentProcessingDelayMs ?? parsed.PAYMENT_PROCESSING_DELAY_MS,
  };
}
