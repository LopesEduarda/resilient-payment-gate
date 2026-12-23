import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import type { Redis } from 'ioredis';
import { createRedisClient } from '../lib/redis.js';

declare module 'fastify' {
  interface FastifyInstance {
    redis: Redis;
  }
}

type RedisPluginOptions = {
  redisUrl: string;
};

const redisPlugin: FastifyPluginAsync<RedisPluginOptions> = async (fastify, options) => {
  const redis = createRedisClient(options.redisUrl);

  await redis.connect();
  await redis.ping();

  fastify.decorate('redis', redis);

  fastify.addHook('onClose', async () => {
    await redis.quit();
  });
};

export default fp(redisPlugin, {
  name: 'redis-plugin',
});
