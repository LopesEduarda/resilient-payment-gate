import Fastify, { type FastifyInstance } from 'fastify';
import { loadConfig, type AppConfig } from './config/env.js';
import errorHandlerPlugin from './plugins/error-handler.plugin.js';
import rateLimitPlugin from './plugins/rate-limit.plugin.js';
import redisPlugin from './plugins/redis.plugin.js';
import healthRoutes from './routes/health.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import { IdempotencyService } from './services/idempotency.service.js';
import { PaymentService } from './services/payment.service.js';
import { RateLimitService } from './services/rate-limit.service.js';

export type BuildAppOptions = {
  config?: Partial<AppConfig>;
};

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig(options.config);

  const app = Fastify({
    logger: {
      level: config.logLevel,
    },
    trustProxy: true,
  });

  app.decorate('config', config);

  await app.register(errorHandlerPlugin);
  await app.register(redisPlugin, { redisUrl: config.redisUrl });

  const rateLimitService = new RateLimitService(app.redis, {
    max: config.rateLimitMax,
    windowMs: config.rateLimitWindowMs,
  });

  await app.register(rateLimitPlugin, {
    rateLimitService,
    failOpen: config.rateLimitFailOpen,
  });

  const idempotencyService = new IdempotencyService(app.redis, {
    ttlSeconds: config.idempotencyTtlSeconds,
    lockTtlSeconds: config.idempotencyLockTtlSeconds,
  });
  const paymentService = new PaymentService(config.paymentProcessingDelayMs);

  await app.register(healthRoutes);
  await app.register(paymentRoutes, { idempotencyService, paymentService });

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
  }
}
