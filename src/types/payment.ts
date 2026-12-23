export type PaymentCurrency = 'BRL' | 'USD' | 'EUR';

export type PaymentStatus = 'APPROVED';

export type CreatePaymentInput = {
  amount: number;
  currency: PaymentCurrency;
  merchantId: string;
  description?: string;
};

export type Payment = {
  id: string;
  amount: number;
  currency: PaymentCurrency;
  merchantId: string;
  description?: string;
  status: PaymentStatus;
  createdAt: string;
};
