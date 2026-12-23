import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { assertRedisAvailable, createTestApp, flushRedis } from '../helpers/app.js';

describe('Rate limiting', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await assertRedisAvailable();
    app = await createTestApp({
      config: {
        rateLimitMax: 2,
        rateLimitWindowMs: 60_000,
        rateLimitFailOpen: false,
      },
    });
  });

  beforeEach(async () => {
    await flushRedis();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns 429 after the configured limit is exceeded', async () => {
    const headers = {
      'x-api-key': 'rate-limit-client',
    };

    const first = await app.inject({ method: 'GET', url: '/health-check-probe', headers });
    const second = await app.inject({ method: 'GET', url: '/health-check-probe', headers });
    const third = await app.inject({ method: 'GET', url: '/health-check-probe', headers });

    expect(first.statusCode).toBe(404);
    expect(first.headers['x-ratelimit-limit']).toBe('2');
    expect(first.headers['x-ratelimit-remaining']).toBe('1');

    expect(second.statusCode).toBe(404);
    expect(second.headers['x-ratelimit-remaining']).toBe('0');

    expect(third.statusCode).toBe(429);
    expect(third.headers['x-ratelimit-limit']).toBe('2');
    expect(third.headers['x-ratelimit-remaining']).toBe('0');
    expect(third.headers['retry-after']).toBeDefined();
    expect(third.json()).toMatchObject({
      error: 'RATE_LIMIT_EXCEEDED',
    });
  });
});
