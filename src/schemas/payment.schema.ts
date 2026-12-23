import { z } from 'zod';

export const createPaymentBodySchema = z.object({
  amount: z.number().int().positive(),
  currency: z.enum(['BRL', 'USD', 'EUR']),
  merchantId: z.string().trim().min(1).max(64),
  description: z.string().trim().max(140).optional(),
});

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(255)
  .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency-Key contains invalid characters');

export type CreatePaymentBody = z.infer<typeof createPaymentBodySchema>;
