# Resilient Payment Gate

API de pagamentos em nível de portfólio, focada em dois problemas de sistemas distribuídos que aparecem em qualquer checkout real: **escritas idempotentes** e **rate limiting em cluster**.

O serviço foi construído com Node.js, TypeScript, Fastify e Redis (`ioredis`). O Redis é a fonte compartilhada da verdade, para que a correção não dependa da memória de um único processo.

## Visão geral

`POST /payments` cria um pagamento somente quando o cliente envia um `Idempotency-Key`. Retries concorrentes com a mesma chave não geram cobrança duplicada: a primeira requisição fica com o lock `PROCESSING`, retries ainda em voo recebem `409 Conflict`, e retries após a conclusão recebem a resposta original com `X-Idempotency-Replayed: true`.

Um limiter global em Redis, no algoritmo de janela deslizante, protege a API por IP ou `X-API-Key`. Os limites são configurados por variáveis de ambiente, e toda resposta limitada expõe os headers padrão de cota.

`GET /health` executa um `PING` real no Redis, para que orquestradores tirem a instância de rotação quando a dependência estiver fora.

## Arquitetura

```mermaid
flowchart TD
  Client[Cliente] --> API[API Fastify]
  API --> RL{Rate limiter<br/>janela deslizante no Redis}
  RL -->|cota excedida| TooMany[429 Too Many Requests]
  RL -->|permitido| Pay[POST /payments]
  Pay --> Key{Idempotency-Key}
  Key -->|ausente ou inválida| BadReq[400 Bad Request]
  Key -->|presente| Acquire[Acquire atômico no Redis]
  Acquire -->|PROCESSING| Conflict[409 Conflict]
  Acquire -->|COMPLETED ou FAILED| Replay[Replay da resposta em cache<br/>X-Idempotency-Replayed: true]
  Acquire -->|lock adquirido| Process[PaymentService]
  Process -->|sucesso| Complete[Grava COMPLETED<br/>TTL 24h]
  Process -->|falha| Fail[Grava FAILED<br/>TTL 24h]
  Complete --> Created[201 Created]
  Fail --> Error[5xx]
  API --> Health[GET /health]
  Health --> Ping[Redis PING]
```

### Ciclo de vida da idempotência

```mermaid
sequenceDiagram
  participant C as Cliente
  participant A as API
  participant R as Redis

  C->>A: POST /payments + Idempotency-Key
  A->>R: EVAL script de acquire
  alt primeira requisição
    R-->>A: ACQUIRED (PROCESSING, TTL do lock)
    A->>A: cria o pagamento
    A->>R: SET COMPLETED (TTL 24h)
    A-->>C: 201 Created
  else retry ainda em voo
    R-->>A: IN_PROGRESS
    A-->>C: 409 Conflict
  else retry após conclusão
    R-->>A: REPLAY do body em cache
    A-->>C: status original + X-Idempotency-Replayed: true
  end
```

## Estrutura do projeto

```text
src/
  config/          Leitura e validação de ambiente
  lib/             Cliente Redis, scripts Lua, erros, JSON canônico
  plugins/         Plugins Fastify: Redis, rate limit, error handler
  routes/          Endpoints HTTP
  schemas/         Validação de request
  services/        Idempotência, pagamentos, rate limiting
  types/           Tipos de domínio compartilhados
tests/
  integration/     Vitest + Fastify inject contra um Redis real
```

## Requisitos

- Node.js 20+
- Docker e Docker Compose
- Redis 7 (fornecido pelo Compose)

## Como rodar localmente

```bash
cp .env.example .env
docker compose up -d redis
npm install
npm run dev
```

A API escuta em `http://localhost:3000`.

Para subir Redis e API juntos:

```bash
docker compose up --build
```

## Comandos úteis

```bash
npm run lint
npm run typecheck
npm run build
npm test
```

Os testes de integração exigem Redis em `REDIS_URL` (padrão `redis://127.0.0.1:6379`).

## Exemplos de API

Health check:

```bash
curl -i http://localhost:3000/health
```

Criar um pagamento:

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

Repetir a mesma requisição. O pagamento não é criado de novo:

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

Os headers esperados no replay incluem `X-Idempotency-Replayed: true`.

Estourar a cota padrão de 10 requisições por minuto:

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

A última chamada retorna `429` com `Retry-After`, `X-RateLimit-Limit` e `X-RateLimit-Remaining`.

## Configuração

| Variável | Padrão | Finalidade |
| --- | --- | --- |
| `PORT` | `3000` | Porta HTTP |
| `REDIS_URL` | `redis://127.0.0.1:6379` | String de conexão do Redis |
| `IDEMPOTENCY_TTL_SECONDS` | `86400` | TTL das chaves completed/failed |
| `IDEMPOTENCY_LOCK_TTL_SECONDS` | `30` | TTL do lock `PROCESSING` |
| `RATE_LIMIT_MAX` | `10` | Requisições permitidas por janela |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Tamanho da janela deslizante |
| `RATE_LIMIT_FAIL_OPEN` | `true` | Liberar tráfego se o limiter não alcançar o Redis |
| `PAYMENT_PROCESSING_DELAY_MS` | `0` | Atraso artificial do processador, útil para observar `409` sob concorrência |

## Decisões de arquitetura e trade-offs

### Por que Redis para idempotência e rate limiting

Os dois problemas precisam de **estado compartilhado, atômico e de baixa latência** entre instâncias da API escaladas horizontalmente.

- Idempotência é um problema de compare-and-set. Dois pods podem receber o mesmo retry ao mesmo tempo. `GET` + `SET` em um script Lua no Redis decide de forma single-threaded: adquirir, rejeitar como em voo, ou fazer replay.
- Rate limiting é um problema de contador com a mesma race. Um limiter em memória local subconta assim que existe mais de um processo, e sticky sessions são um substituto frágil.
- Os TTLs do Redis mapeiam bem os dois domínios: 24h para respostas idempotentes, um lock curto para trabalho em voo e um TTL de janela para as chaves de cota.
- Uma única dependência mantém a superfície operacional pequena neste serviço. O mesmo cliente, health check e política de falha cobrem as duas funcionalidades.

Uma unique constraint relacional poderia persistir chaves de idempotência, mas encaixa pior em locks quentes, expiração automática e contadores por requisição. O Redis é a camada de coordenação; um ledger durável de pagamentos ainda pertenceria a um banco de dados em um processador de pagamentos de produção.

### Janela deslizante vs token bucket

Este projeto usa um **sliding window log** implementado com sorted set no Redis:

1. Remove timestamps mais antigos que a janela.
2. Conta os membros restantes.
3. Adiciona a requisição atual se a contagem estiver abaixo do limite.

O algoritmo é preciso nas bordas da janela, o que importa em APIs de pagamento que, de outro modo, recebem rajadas no reset de uma janela fixa. O custo é memória proporcional às requisições por identidade por janela. No padrão de 10 req/min isso é irrelevante. Em limites muito altos, token bucket ou sliding window counter usam menos memória e costumam ser o próximo passo.

O Lua mantém o ciclo read-modify-write atômico. O `TIME` do Redis é usado para que o clock skew da API não distorça a janela.

### TTL do lock PROCESSING vs TTL de 24h do registro

Respostas completed e failed permanecem no Redis por 24 horas, alinhadas às janelas comuns de retry de provedores de pagamento.

O lock `PROCESSING` usa um TTL mais curto (30s por padrão). Se um worker cair depois de adquirir a chave, os clientes não ficam bloqueados por um dia inteiro. O trade-off é que um pagamento mais lento que o TTL do lock poderia ser retentado em paralelo. Sistemas de produção fecham essa lacuna com timeout de pagamento abaixo do TTL do lock, fencing token ou outbox durável chaveado pela mesma chave de idempotência.

### Fingerprint da requisição

A chave em cache guarda um SHA-256 do body canônico da requisição. Reusar um `Idempotency-Key` com payload diferente retorna `422 Unprocessable Entity`, em vez de fazer replay silencioso do pagamento errado.

### Falhas do Redis: fail-open vs fail-closed

O Redis está no caminho crítico, então a política de falha é explícita e diferente por preocupação.

**Idempotência é fail-closed.** Se o Redis não conseguir adquirir ou persistir uma chave, `POST /payments` retorna `503`. Criar um pagamento sem garantia de unicidade é pior do que pedir retry ao cliente. A mesma política vale no boot: o processo não sobe a menos que o Redis responda `PING`.

**Rate limiting é fail-open por padrão** (`RATE_LIMIT_FAIL_OPEN=true`). Se o limiter não alcançar o Redis, a requisição segue. A disponibilidade do checkout costuma valer mais do que impor cota durante uma queda do cache. Defina `RATE_LIMIT_FAIL_OPEN=false` quando a API precisar cortar carga mesmo com o Redis fora; nesse caso o limiter retorna `503`.

**Health checks são fail-closed.** `GET /health` retorna `503` quando o `PING` falha, para que o Kubernetes ou um load balancer pare de enviar tráfego a uma instância que não consegue coordenar idempotência.

Controles adicionais de produção que cabem em volta deste desenho:

- Redis Sentinel ou Cluster, com timeouts menores que o orçamento de retry do cliente.
- Databases ou instâncias Redis separadas se o tráfego de rate limit não deve competir com as chaves de idempotência.
- Persistência (`AOF`) para que um restart do Redis não perca registros de idempotência ainda na janela. Perder essas chaves reabre uma janela de cobrança duplicada até os clientes pararem de retentar.
- Métricas de `409`, `429`, hits de replay e erros de Redis. Um pico de `409` geralmente indica que o timeout do cliente é menor que a latência do pagamento.

## Benchmarks & Load Testing

O teste de carga valida dois comportamentos sob pressão: um único pagamento criado quando várias requisições compartilham a mesma `Idempotency-Key`, e bloqueio `429` depois que a cota do rate limiter é ultrapassada.

### Como rodar

Suba a API e o Redis, depois execute um dos clientes:

```bash
docker compose up -d redis
npm run build
PAYMENT_PROCESSING_DELAY_MS=80 npm start
```

Autocannon, para quem não tem k6 instalado:

```bash
npm run test:load
```

k6, o cenário completo com métricas customizadas:

```bash
k6 run tests/load-test.js
```

Se a API não estiver em `http://localhost:3000`:

```bash
BASE_URL=http://127.0.0.1:3001 npm run test:load
k6 run -e BASE_URL=http://127.0.0.1:3001 tests/load-test.js
```

`PAYMENT_PROCESSING_DELAY_MS=80` alonga a janela `PROCESSING` o bastante para o teste observar `409 Conflict`. Com o atraso padrão `0`, a corrida ainda cria um único pagamento, mas os retries tendem a cair no replay em vez do conflito.

### Resultado real

Capturado em 23 dez 2026, com a API em `http://127.0.0.1:3001`, Redis local, `RATE_LIMIT_MAX=10` e `PAYMENT_PROCESSING_DELAY_MS=80`. O k6 foi executado via Docker (`grafana/k6`), porque o binário local não estava disponível neste ambiente.

k6 (`tests/load-test.js`):

```text
  █ THRESHOLDS

    checks
    ✓ 'rate>0.95' rate=100.00%

    payments_created
    ✓ 'count==1' count=1

    rate_limit_blocks
    ✓ 'count>0' count=10

  █ TOTAL RESULTS

    checks_total.......: 92      234.814118/s
    checks_succeeded...: 100.00% 92 out of 92
    checks_failed......: 0.00%   0 out of 92

    ✓ API is healthy before load
    ✓ idempotency returns 200, 201 or 409
    ✓ replayed responses expose X-Idempotency-Replayed
    ✓ rate limit returns 201 or 429
    ✓ 429 includes Retry-After
    ✓ completed key is replayed after the race

    CUSTOM
    idempotency_conflicts..........: 24    61.255857/s
    idempotency_replays............: 1     2.552327/s
    payments_created...............: 1     2.552327/s
    rate_limit_blocks..............: 10    25.523274/s

    HTTP
    http_req_duration..............: avg=31.06ms min=600.17µs med=19.19ms max=96.51ms p(90)=93.8ms  p(95)=95.07ms
    http_req_failed................: 0.00% 0 out of 47
    http_reqs......................: 47    119.959386/s
```

Autocannon (`npm run test:load`): 20 conexões, 40 requests, mesma `Idempotency-Key` e mesma `X-API-Key`.

```text
Running 40 requests test @ http://127.0.0.1:3001/payments
20 connections

┌─────────┬──────┬──────┬───────┬───────┬─────────┬──────────┬───────┐
│ Stat    │ 2.5% │ 50%  │ 97.5% │ 99%   │ Avg     │ Stdev    │ Max   │
├─────────┼──────┼──────┼───────┼───────┼─────────┼──────────┼───────┤
│ Latency │ 1 ms │ 2 ms │ 12 ms │ 94 ms │ 7.43 ms │ 14.53 ms │ 94 ms │
└─────────┴──────┴──────┴───────┴───────┴─────────┴──────────┴───────┘

┌──────┬───────┐
│ Code │ Count │
├──────┼───────┤
│ 201  │ 1     │
├──────┼───────┤
│ 409  │ 9     │
├──────┼───────┤
│ 429  │ 30    │
└──────┴───────┘

40 requests in 1.01s, 12.9 kB read
```

### O que esses números comprovam

No k6, 25 VUs dispararam a mesma `Idempotency-Key` ao mesmo tempo. `payments_created=1` e `idempotency_conflicts=24` mostram que o lock `PROCESSING` no Redis serializou a corrida: só a primeira requisição criou o pagamento, e as demais receberam `409` em vez de gerar cobranças duplicadas. O replay posterior, com `X-Idempotency-Replayed: true`, confirma que a resposta `COMPLETED` ficou disponível depois da janela de processamento.

No burst de rate limit, 20 tentativas com a mesma `X-API-Key` produziram `rate_limit_blocks=10`. Com cota de 10 req/min, a 11ª chamada em diante foi rejeitada com `429` e `Retry-After`. O Autocannon reforça o mesmo desenho em um único fluxo: 1x `201`, 9x `409` enquanto a chave estava `PROCESSING`, e 30x `429` depois que a cota daquela API key se esgotou.

A latência média ficou na casa de dezenas de milissegundos porque o teste inclui o atraso artificial de 80 ms e o round-trip ao Redis. O ponto do benchmark aqui é correção sob concorrência, não throughput máximo.
