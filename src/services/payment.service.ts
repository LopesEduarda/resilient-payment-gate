import { randomUUID } from 'node:crypto';
import type { CreatePaymentInput, Payment } from '../types/payment.js';

export class PaymentService {
  constructor(private readonly processingDelayMs = 0) {}

  async create(input: CreatePaymentInput): Promise<Payment> {
    if (this.processingDelayMs > 0) {
      await sleep(this.processingDelayMs);
    }

    const payment: Payment = {
      id: `pay_${randomUUID()}`,
      amount: input.amount,
      currency: input.currency,
      merchantId: input.merchantId,
      status: 'APPROVED',
      createdAt: new Date().toISOString(),
    };

    if (input.description !== undefined) {
      payment.description = input.description;
    }

    return payment;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
