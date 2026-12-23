export type IdempotencyStatus = 'PROCESSING' | 'COMPLETED' | 'FAILED';

export type CachedHttpResponse = {
  statusCode: number;
  body: string;
};

export type IdempotencyAcquireResult =
  | { outcome: 'ACQUIRED' }
  | { outcome: 'IN_PROGRESS' }
  | { outcome: 'FINGERPRINT_MISMATCH' }
  | { outcome: 'REPLAY'; status: 'COMPLETED' | 'FAILED'; response: CachedHttpResponse };
