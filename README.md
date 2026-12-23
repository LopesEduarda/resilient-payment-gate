# Resilient Payment Gate

A portfolio-grade payment API focused on two distributed-systems problems that show up in every real checkout path: **idempotent writes** and **cluster-wide rate limiting**.

The service is built with Node.js, TypeScript, Fastify, and Redis (`ioredis`). Redis is the shared source of truth so correctness does not depend on a single process memory.

## Overview

`POST /payments` creates a payment only when the client sends an `Idempotency-Key`. Concurrent retries with the same key cannot double-charge: the first request owns a `PROCESSING` lock, later in-flight retries receive `409 Conflict`, and completed retries receive the original response with `X-Idempotency-Replayed: true`.

A global Redis sliding-window limiter protects the API by IP or `X-API-Key`. Limits are configured through environment variables, and every limited response exposes standard quota headers.

`GET /health` performs a real Redis `PING`, so orchestrators can take an instance out of rotation when the dependency is down.

## Architecture

```mermaid
flowchart TD
  Client[Client] --> API[Fastify API]
  API --> RL{Rate limiter<br/>Redis sliding window}
  RL -->|quota exceeded| TooMany[429 Too Many Requests]
  RL -->|allowed| Pay[POST /payments]
  Pay --> Key{Idempotency-Key}
  Key -->|missing or invalid| BadReq[400 Bad Request]
  Key -->|present| Acquire[Atomic Redis acquire]
  Acquire -->|PROCESSING| Conflict[409 Conflict]
  Acquire -->|COMPLETED or FAILED| Replay[Replay cached response<br/>X-Idempotency-Replayed: true]
  Acquire -->|lock acquired| Process[PaymentService]
  Process -->|success| Complete[Store COMPLETED<br/>TTL 24h]
  Process -->|failure| Fail[Store FAILED<br/>TTL 24h]
  Complete --> Created[201 Created]
  Fail --> Error[5xx]
  API --> Health[GET /health]
  Health --> Ping[Redis PING]
```

### Idempotency lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant R as Redis

  C->>A: POST /payments + Idempotency-Key
  A->>R: EVAL acquire script
  alt first request
    R-->>A: ACQUIRED (PROCESSING, lock TTL)
    A->>A: create payment
    A->>R: SET COMPLETED (TTL 24h)
    A-->>C: 201 Created
  else retry while in flight
    R-->>A: IN_PROGRESS
    A-->>C: 409 Conflict
  else retry after completion
    R-->>A: REPLAY cached body
    A-->>C: original status + X-Idempotency-Replayed: true
  end
```

## Project structure

```text
src/
  config/          Environment parsing
  lib/             Redis client, Lua scripts, errors, canonical JSON
  plugins/         Fastify plugins: Redis, rate limit, error handler
  routes/          HTTP endpoints
  schemas/         Request validation
  services/        Idempotency, payments, rate limiting
  types/           Shared domain types
tests/
  integration/     Vitest + Fastify inject against a real Redis
```

## Requirements

- Node.js 20+
- Docker and Docker Compose
- Redis 7 (provided by Compose)

## Run locally

```bash
cp .env.example .env
docker compose up -d redis
npm install
npm run dev
```

The API listens on `http://localhost:3000`.

To run Redis and the API together:

```bash
docker compose up --build
```

## Useful commands

```bash
npm run lint
npm run typecheck
npm run build
npm test
```

Integration tests require Redis on `REDIS_URL` (default `redis://127.0.0.1:6379`).

## API examples

Health check:

```bash
curl -i http://localhost:3000/health
```

Create a payment:

```bash
curl -i http://localhost:3000/payments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 7c9e6679-7425-40de-944b-e07fc1f90ae7" \
  -H "X-API-Key: demo-client" \
  -d '{
    "amount": 2590,
    "currency": "BRL",
    "merchantId": "mrc_portfolio",
    "description": "Order 42"
  }'
```

Replay the same request. The payment is not created again:

```bash
curl -i http://localhost:3000/payments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 7c9e6679-7425-40de-944b-e07fc1f90ae7" \
  -H "X-API-Key: demo-client" \
  -d '{
    "amount": 2590,
    "currency": "BRL",
    "merchantId": "mrc_portfolio",
    "description": "Order 42"
  }'
```

Expected replay headers include `X-Idempotency-Replayed: true`.

Exceed the default quota of 10 requests per minute:

```bash
for i in $(seq 1 11); do
  curl -s -o /dev/null -w "%{http_code}\n" \
    http://localhost:3000/payments \
    -H "Content-Type: application/json" \
    -H "Idempotency-Key: burst-$i-key" \
    -H "X-API-Key: burst-client" \
    -d '{"amount":1000,"currency":"BRL","merchantId":"mrc_portfolio"}'
done
```

The last call returns `429` with `Retry-After`, `X-RateLimit-Limit`, and `X-RateLimit-Remaining`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis connection string |
| `IDEMPOTENCY_TTL_SECONDS` | `86400` | TTL for completed/failed keys |
| `IDEMPOTENCY_LOCK_TTL_SECONDS` | `30` | TTL for the `PROCESSING` lock |
| `RATE_LIMIT_MAX` | `10` | Requests allowed per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Sliding window size |
| `RATE_LIMIT_FAIL_OPEN` | `true` | Allow traffic if the limiter cannot reach Redis |

## Architecture Decisions & Trade-offs

### Why Redis for both idempotency and rate limiting

Both problems need **shared, atomic, low-latency state** across horizontally scaled API instances.

- Idempotency is a compare-and-set problem. Two pods can receive the same retry at the same time. Redis `GET` + `SET` in a Lua script gives a single-threaded decision: acquire, reject as in-flight, or replay.
- Rate limiting is a counter problem with the same race. A local in-memory limiter under-counts as soon as there is more than one process, and sticky sessions are a fragile substitute.
- Redis TTLs map cleanly onto both domains: 24h for idempotent responses, a short lock for in-flight work, and a window TTL for quota keys.
- One dependency keeps the operational surface small for this service. The same client, health check, and failure policy cover both features.

A relational unique constraint could persist idempotency keys, but it is a poorer fit for hot locks, automatic expiry, and per-request rate counters. Redis is the coordination layer; a durable payment ledger would still belong in a database in a production payment processor.

### Sliding window vs token bucket

This project uses a **sliding window log** implemented with a Redis sorted set:

1. Drop timestamps older than the window.
2. Count remaining members.
3. Add the current request if the count is below the limit.

The algorithm is accurate at window boundaries, which matters for payment APIs that otherwise get burst traffic at the reset of a fixed window. The cost is memory proportional to requests per identity per window. For a 10 req/min default this is negligible. At very high limits, a token bucket or sliding window counter uses less memory and is the usual next step.

Lua keeps the read-modify-write cycle atomic. Redis `TIME` is used so API clock skew does not distort the window.

### PROCESSING lock TTL vs 24h record TTL

Completed and failed responses stay in Redis for 24 hours, matching common payment-provider retry windows.

The `PROCESSING` lock uses a shorter TTL (30s by default). If a worker crashes after acquiring the key, clients are not blocked for a full day. The trade-off is that a payment slower than the lock TTL could be retried concurrently. Production systems close that gap with a payment timeout below the lock TTL, a fencing token, or a durable outbox keyed by the same idempotency key.

### Request fingerprint

The cached key stores a SHA-256 of the canonical request body. Reusing an `Idempotency-Key` with a different payload returns `422 Unprocessable Entity` instead of silently replaying the wrong payment.

### Redis failure modes: fail-open vs fail-closed

Redis is on the critical path, so the failure policy is explicit and different per concern.

**Idempotency is fail-closed.** If Redis cannot acquire or persist a key, `POST /payments` returns `503`. Creating a payment without a uniqueness guarantee is worse than asking the client to retry. The same policy applies at boot: the process does not start unless Redis answers `PING`.

**Rate limiting is fail-open by default** (`RATE_LIMIT_FAIL_OPEN=true`). If the limiter cannot reach Redis, the request continues. Availability of checkout is usually more valuable than enforcing a quota during a cache outage. Set `RATE_LIMIT_FAIL_OPEN=false` when the API must shed load even if Redis is down; the limiter then returns `503`.

**Health checks are fail-closed.** `GET /health` returns `503` when `PING` fails, so Kubernetes or a load balancer can stop sending traffic to an instance that cannot coordinate idempotency.

Additional production controls that belong around this design:

- Redis Sentinel or Cluster, with timeouts shorter than the client retry budget.
- Separate Redis databases or instances if rate-limit traffic should not contend with idempotency keys.
- Persistence (`AOF`) so a Redis restart does not drop in-window idempotency records. Losing those keys reopens a double-charge window until clients stop retrying.
- Metrics for `409`, `429`, replay hits, and Redis errors. A spike in `409` usually means client timeouts are shorter than payment latency.
