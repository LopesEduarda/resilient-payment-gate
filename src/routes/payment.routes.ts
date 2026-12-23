import type { FastifyPluginAsync } from 'fastify';
import { AppError } from '../lib/errors.js';
import { createPaymentBodySchema, idempotencyKeySchema } from '../schemas/payment.schema.js';
import type { IdempotencyService } from '../services/idempotency.service.js';
import type { PaymentService } from '../services/payment.service.js';

type PaymentRoutesOptions = {
  idempotencyService: IdempotencyService;
  paymentService: PaymentService;
};

const paymentRoutes: FastifyPluginAsync<PaymentRoutesOptions> = async (fastify, options) => {
  fastify.post('/payments', async (request, reply) => {
    const rawKey = request.headers['idempotency-key'];

    if (typeof rawKey !== 'string' || rawKey.trim().length === 0) {
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    }

    const idempotencyKey = idempotencyKeySchema.parse(rawKey);
    const body = createPaymentBodySchema.parse(request.body);
    const fingerprint = options.idempotencyService.fingerprint({
      method: request.method,
      path: request.url,
      body,
    });

    const acquired = await options.idempotencyService.acquire(idempotencyKey, fingerprint);

    if (acquired.outcome === 'IN_PROGRESS') {
      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_IN_PROGRESS',
        'A request with this Idempotency-Key is already being processed',
      );
    }

    if (acquired.outcome === 'FINGERPRINT_MISMATCH') {
      throw new AppError(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different request payload',
      );
    }

    if (acquired.outcome === 'REPLAY') {
      reply.header('X-Idempotency-Replayed', 'true');
      return reply
        .code(acquired.response.statusCode)
        .type('application/json')
        .send(JSON.parse(acquired.response.body) as unknown);
    }

    try {
      const payment = await options.paymentService.create({
        amount: body.amount,
        currency: body.currency,
        merchantId: body.merchantId,
        ...(body.description !== undefined ? { description: body.description } : {}),
      });

      await options.idempotencyService.complete(idempotencyKey, fingerprint, {
        statusCode: 201,
        body: JSON.stringify(payment),
      });

      return reply.code(201).send(payment);
    } catch (error) {
      await options.idempotencyService.fail(idempotencyKey, fingerprint, {
        statusCode: 500,
        body: JSON.stringify({
          error: 'PAYMENT_PROCESSING_FAILED',
          message: 'Unable to process payment',
        }),
      });

      throw error;
    }
  });
};

export default paymentRoutes;
