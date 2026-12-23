import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { assertRedisAvailable, createTestApp } from '../helpers/app.js';

describe('GET /health', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await assertRedisAvailable();
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns 200 when Redis is reachable', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/health',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      redis: 'up',
    });
  });
});
