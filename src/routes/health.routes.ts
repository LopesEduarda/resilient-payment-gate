import type { FastifyPluginAsync } from 'fastify';
import { pingRedis } from '../lib/redis.js';

const healthRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/health', async (_request, reply) => {
    const redisUp = await pingRedis(fastify.redis);

    if (!redisUp) {
      return reply.code(503).send({
        status: 'degraded',
        redis: 'down',
      });
    }

    return reply.code(200).send({
      status: 'ok',
      redis: 'up',
    });
  });
};

export default healthRoutes;
