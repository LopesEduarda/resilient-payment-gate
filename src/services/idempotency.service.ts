import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { canonicalize } from '../lib/canonical-json.js';
import { RedisUnavailableError } from '../lib/errors.js';
import {
  ACQUIRE_IDEMPOTENCY_SCRIPT,
  FINALIZE_IDEMPOTENCY_SCRIPT,
} from '../lib/scripts.js';
import type { CachedHttpResponse, IdempotencyAcquireResult } from '../types/idempotency.js';

type IdempotencyServiceOptions = {
  ttlSeconds: number;
  lockTtlSeconds: number;
};

type StoredAcquireResult = {
  outcome: string;
  status?: 'COMPLETED' | 'FAILED';
  statusCode?: number;
  body?: string;
};

export class IdempotencyService {
  constructor(
    private readonly redis: Redis,
    private readonly options: IdempotencyServiceOptions,
  ) {}

  fingerprint(payload: unknown): string {
    return createHash('sha256').update(canonicalize(payload)).digest('hex');
  }

  async acquire(key: string, fingerprint: string): Promise<IdempotencyAcquireResult> {
    const redisKey = this.redisKey(key);

    try {
      const raw = await this.redis.eval(
        ACQUIRE_IDEMPOTENCY_SCRIPT,
        1,
        redisKey,
        String(this.options.lockTtlSeconds),
        fingerprint,
        new Date().toISOString(),
      );

      return this.parseAcquireResult(raw);
    } catch (error) {
      throw new RedisUnavailableError(
        error instanceof Error ? error.message : 'Failed to acquire idempotency lock',
      );
    }
  }

  async complete(key: string, fingerprint: string, response: CachedHttpResponse): Promise<void> {
    await this.finalize(key, fingerprint, 'COMPLETED', response);
  }

  async fail(key: string, fingerprint: string, response: CachedHttpResponse): Promise<void> {
    await this.finalize(key, fingerprint, 'FAILED', response);
  }

  private async finalize(
    key: string,
    fingerprint: string,
    status: 'COMPLETED' | 'FAILED',
    response: CachedHttpResponse,
  ): Promise<void> {
    const payload = JSON.stringify({
      status,
      fingerprint,
      statusCode: response.statusCode,
      body: response.body,
      completedAt: new Date().toISOString(),
    });

    try {
      await this.redis.eval(
        FINALIZE_IDEMPOTENCY_SCRIPT,
        1,
        this.redisKey(key),
        String(this.options.ttlSeconds),
        payload,
        fingerprint,
      );
    } catch (error) {
      throw new RedisUnavailableError(
        error instanceof Error ? error.message : 'Failed to persist idempotency result',
      );
    }
  }

  private parseAcquireResult(raw: unknown): IdempotencyAcquireResult {
    if (typeof raw !== 'string') {
      throw new RedisUnavailableError('Unexpected idempotency script response');
    }

    const parsed = JSON.parse(raw) as StoredAcquireResult;

    if (parsed.outcome === 'ACQUIRED') {
      return { outcome: 'ACQUIRED' };
    }

    if (parsed.outcome === 'IN_PROGRESS') {
      return { outcome: 'IN_PROGRESS' };
    }

    if (parsed.outcome === 'FINGERPRINT_MISMATCH') {
      return { outcome: 'FINGERPRINT_MISMATCH' };
    }

    if (
      parsed.outcome === 'REPLAY' &&
      (parsed.status === 'COMPLETED' || parsed.status === 'FAILED') &&
      typeof parsed.statusCode === 'number' &&
      typeof parsed.body === 'string'
    ) {
      return {
        outcome: 'REPLAY',
        status: parsed.status,
        response: {
          statusCode: parsed.statusCode,
          body: parsed.body,
        },
      };
    }

    throw new RedisUnavailableError('Unable to parse idempotency state');
  }

  private redisKey(key: string): string {
    return `idempotency:${key}`;
  }
}
