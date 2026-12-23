import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { buildApp, type BuildAppOptions } from '../../src/app.js';

export async function createTestApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  return buildApp({
    config: {
      logLevel: 'silent',
      rateLimitMax: 1000,
      rateLimitFailOpen: false,
      ...options.config,
    },
  });
}

export async function flushRedis(): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
  await redis.flushdb();
  await redis.quit();
}

export async function assertRedisAvailable(): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: 1,
    lazyConnect: true,
  });

  try {
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== 'PONG') {
      throw new Error('Redis ping did not return PONG');
    }
  } catch (error) {
    throw new Error(
      'Redis is required for integration tests. Start it with "docker compose up -d redis".',
      { cause: error },
    );
  } finally {
    redis.disconnect();
  }
}

export const paymentPayload = {
  amount: 2590,
  currency: 'BRL' as const,
  merchantId: 'mrc_portfolio',
  description: 'Order 42',
};
