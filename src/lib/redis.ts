import { Redis } from 'ioredis';

export function createRedisClient(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: true,
    retryStrategy(times) {
      if (times > 5) {
        return null;
      }

      return Math.min(times * 200, 1_000);
    },
  });
}

export async function pingRedis(redis: Redis): Promise<boolean> {
  try {
    const response = await redis.ping();
    return response === 'PONG';
  } catch {
    return false;
  }
}
