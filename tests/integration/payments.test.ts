import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  assertRedisAvailable,
  createTestApp,
  flushRedis,
  paymentPayload,
} from '../helpers/app.js';

describe('POST /payments', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await assertRedisAvailable();
    app = await createTestApp();
  });

  beforeEach(async () => {
    await flushRedis();
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates a payment when Idempotency-Key is provided', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/payments',
      headers: {
        'idempotency-key': 'pay-create-001',
        'content-type': 'application/json',
      },
      payload: paymentPayload,
    });

    expect(response.statusCode).toBe(201);
    expect(response.headers['x-idempotency-replayed']).toBeUndefined();
    expect(response.headers['x-ratelimit-limit']).toBe('1000');
    expect(response.json()).toMatchObject({
      amount: paymentPayload.amount,
      currency: paymentPayload.currency,
      merchantId: paymentPayload.merchantId,
      description: paymentPayload.description,
      status: 'APPROVED',
    });
    expect(response.json().id).toMatch(/^pay_/);
  });

  it('replays the cached response for a duplicated Idempotency-Key', async () => {
    const headers = {
      'idempotency-key': 'pay-replay-001',
      'content-type': 'application/json',
    };

    const first = await app.inject({
      method: 'POST',
      url: '/payments',
      headers,
      payload: paymentPayload,
    });

    const second = await app.inject({
      method: 'POST',
      url: '/payments',
      headers,
      payload: paymentPayload,
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.headers['x-idempotency-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
  });

  it('rejects a missing Idempotency-Key header', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/payments',
      headers: {
        'content-type': 'application/json',
      },
      payload: paymentPayload,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: 'IDEMPOTENCY_KEY_REQUIRED',
    });
  });
});
