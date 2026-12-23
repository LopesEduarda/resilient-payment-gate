import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const replayCount = new Counter('idempotency_replays');
const conflictCount = new Counter('idempotency_conflicts');
const rateLimitedCount = new Counter('rate_limit_blocks');
const createdCount = new Counter('payments_created');

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

http.setResponseCallback(http.expectedStatuses(200, 201, 409, 429));

const paymentBody = JSON.stringify({
  amount: 2590,
  currency: 'BRL',
  merchantId: 'mrc_load',
  description: 'k6 concurrent payment',
});

export const options = {
  scenarios: {
    idempotency_concurrency: {
      executor: 'shared-iterations',
      vus: 25,
      iterations: 25,
      maxDuration: '20s',
      exec: 'idempotencyUnderConcurrency',
    },
    rate_limit_burst: {
      executor: 'shared-iterations',
      vus: 5,
      iterations: 20,
      maxDuration: '20s',
      exec: 'rateLimitBurst',
    },
  },
  thresholds: {
    checks: ['rate>0.95'],
    payments_created: ['count==1'],
    rate_limit_blocks: ['count>0'],
  },
};

export function setup() {
  const health = http.get(`${BASE_URL}/health`);
  check(health, {
    'API is healthy before load': (res) => res.status === 200,
  });

  const stamp = Date.now();

  return {
    idempotencyKey: `k6-idem-${stamp}`,
    rateLimitApiKey: `k6-rl-${stamp}`,
  };
}

export function idempotencyUnderConcurrency(data) {
  const response = http.post(`${BASE_URL}/payments`, paymentBody, {
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': data.idempotencyKey,
      'X-API-Key': `k6-idem-vu-${__VU}`,
    },
  });

  const replayed = headerValue(response, 'X-Idempotency-Replayed') === 'true';

  if (replayed) {
    replayCount.add(1);
  }

  if (response.status === 409) {
    conflictCount.add(1);
  }

  if ((response.status === 200 || response.status === 201) && !replayed) {
    createdCount.add(1);
  }

  check(response, {
    'idempotency returns 200, 201 or 409': (res) =>
      res.status === 200 || res.status === 201 || res.status === 409,
    'replayed responses expose X-Idempotency-Replayed': (res) =>
      !replayed || headerValue(res, 'X-Idempotency-Replayed') === 'true',
  });
}

export function rateLimitBurst(data) {
  const response = http.post(`${BASE_URL}/payments`, paymentBody, {
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `k6-rl-${__VU}-${__ITER}-${Date.now()}`,
      'X-API-Key': data.rateLimitApiKey,
    },
  });

  if (response.status === 429) {
    rateLimitedCount.add(1);
  }

  check(response, {
    'rate limit returns 201 or 429': (res) => res.status === 201 || res.status === 429,
    '429 includes Retry-After': (res) =>
      res.status !== 429 || Boolean(headerValue(res, 'Retry-After')),
  });
}

export function teardown(data) {
  sleep(0.2);

  const response = http.post(`${BASE_URL}/payments`, paymentBody, {
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': data.idempotencyKey,
      'X-API-Key': 'k6-idem-replay',
    },
  });

  const replayed = headerValue(response, 'X-Idempotency-Replayed') === 'true';

  if (replayed) {
    replayCount.add(1);
  }

  check(response, {
    'completed key is replayed after the race': (res) =>
      (res.status === 200 || res.status === 201) &&
      headerValue(res, 'X-Idempotency-Replayed') === 'true',
  });
}

function headerValue(response, name) {
  const headers = response.headers;
  return headers[name] || headers[name.toLowerCase()] || headers[name.toUpperCase()] || '';
}
