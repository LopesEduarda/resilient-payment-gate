import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { SLIDING_WINDOW_RATE_LIMIT_SCRIPT } from '../lib/scripts.js';

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
};

type RateLimitServiceOptions = {
  max: number;
  windowMs: number;
};

export class RateLimitService {
  constructor(
    private readonly redis: Redis,
    private readonly options: RateLimitServiceOptions,
  ) {}

  async consume(identity: string): Promise<RateLimitResult> {
    const raw = await this.redis.eval(
      SLIDING_WINDOW_RATE_LIMIT_SCRIPT,
      1,
      `ratelimit:${identity}`,
      String(this.options.windowMs),
      String(this.options.max),
      `${Date.now()}:${randomUUID()}`,
    );

    if (!Array.isArray(raw) || raw.length < 4) {
      throw new Error('Unexpected rate limit script response');
    }

    const allowed = Number(raw[0]) === 1;
    const limit = Number(raw[1]);
    const remaining = Number(raw[2]);
    const retryAfterSeconds = Number(raw[3]);

    return {
      allowed,
      limit,
      remaining,
      retryAfterSeconds,
    };
  }
}
