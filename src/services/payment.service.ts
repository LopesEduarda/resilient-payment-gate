import { randomUUID } from 'node:crypto';
import type { CreatePaymentInput, Payment } from '../types/payment.js';

export class PaymentService {
  async create(input: CreatePaymentInput): Promise<Payment> {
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
