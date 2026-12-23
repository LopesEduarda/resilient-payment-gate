import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { RateLimitService } from '../services/rate-limit.service.js';

type RateLimitPluginOptions = {
  rateLimitService: RateLimitService;
  failOpen: boolean;
};

const rateLimitPlugin: FastifyPluginAsync<RateLimitPluginOptions> = async (fastify, options) => {
  fastify.addHook('onRequest', async (request, reply) => {
    if (request.url === '/health' || request.url.startsWith('/health?')) {
      return;
    }

    try {
      const result = await options.rateLimitService.consume(resolveIdentity(request));

      reply.header('X-RateLimit-Limit', String(result.limit));
      reply.header('X-RateLimit-Remaining', String(result.remaining));

      if (!result.allowed) {
        reply.header('Retry-After', String(result.retryAfterSeconds));
        return reply.code(429).send({
          error: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests',
        });
      }
    } catch (error) {
      request.log.error({ err: error }, 'Rate limiter failed');

      if (options.failOpen) {
        return;
      }

      return reply.code(503).send({
        error: 'RATE_LIMIT_UNAVAILABLE',
        message: 'Rate limiter is unavailable',
      });
    }
  });
};

function resolveIdentity(request: FastifyRequest): string {
  const apiKey = request.headers['x-api-key'];

  if (typeof apiKey === 'string' && apiKey.trim().length > 0) {
    return `key:${apiKey.trim()}`;
  }

  return `ip:${request.ip}`;
}

export default fp(rateLimitPlugin, {
  name: 'rate-limit-plugin',
});
