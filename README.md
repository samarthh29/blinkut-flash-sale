# Blinkut Flash Sale

Backend for a flash sale across 500 dark stores that never sells more than it has.
Built for India AI Open, Round 2.

**Live link:** https://blinkut-flash-sale-is9m.onrender.com opens the dashboard (free hosting: after 15 idle minutes the first request takes about a minute)

How it works and why: [ARCHITECTURE.md](ARCHITECTURE.md).

## Try it in a minute

With Node installed, against the live site. The first command may need a minute to wake it.

```
git clone https://github.com/samarthh29/blinkut-flash-sale.git
cd blinkut-flash-sale
npm ci
npm run test:live -- https://blinkut-flash-sale-is9m.onrender.com
npm run test:orders -- https://blinkut-flash-sale-is9m.onrender.com
```

The first test sends 500 reserves at once for 100 units: exactly 100 succeed. The second buys something, makes one
payment fail, and checks both orders and their messages. Then look at the
[dashboard](https://blinkut-flash-sale-is9m.onrender.com/dashboard).

## Services

| Service | Port | Job |
|---|---|---|
| inventory | 3000 | Owns the stock. Holds units, sells them, or gives them back. |
| checkout | 3001 | Turns a hold into an order and runs the payment steps. |
| payment | 3002 | Mock payment provider. Sends signed webhooks after a delay. |
| catalog | 3003 | Lists products from its own copy of the stock, updated from events. |
| notification | 3004 | Turns order events into messages for the buyer, one per event. |
| ops | 3005 | Serves the dashboard at /dashboard, the numbers behind it, and the AI ops tools at /mcp. |
| gateway | 80 | On the server, the only part reachable from outside. |

## Feature status

| Item | Status |
|---|---|
| M1 API docs, event schemas, auth | Done. [OpenAPI](docs/openapi.yaml) for the API and [AsyncAPI](docs/asyncapi.yaml) for events. Tokens for users and between services. |
| M2 Reserve, confirm, release, TTL | Done, live. Holds last 5 minutes, then a sweeper returns the units. |
| M3 Checkout saga | Done, live. Signed webhooks, release or refund when something fails, and safe repeats with `Idempotency-Key`. |
| M4 Outbox, read model, replay | Done, live. Stock and order events go through outboxes to Redis streams. The catalog and notification services read them, and events can be replayed. |
| M5 Spike protection | Done, live. Cached product lists, limits per user, backpressure (429 with Retry-After), and a waiting room for flash products. |
| M6 Load test | Done, on the live site: 500 buyers for 100 units, 0 oversold, 0% errors. See [docs/LOAD_TEST.md](docs/LOAD_TEST.md). |
| M7 Observability, AI ops | Done, live. Structured logs with correlation IDs, RED metrics, a [dashboard](https://blinkut-flash-sale-is9m.onrender.com/dashboard), and [AI ops tools](#ai-ops) that let an AI explain error spikes. |
| Dead-letter queue | Done, live. Events that keep failing are set aside and can be replayed. See [Events](#events). |
| Chaos test | Done. `npm run test:chaos` kills services in the middle of a sale. See [Chaos test](#chaos-test). |
| Bonus: nearest store | `GET /api/products/:id/nearest-stores` finds up to 3 stores with stock within 10 km, nearest first. Reserve still answers 409 when a store is sold out. Check: `npm run test:nearest -- <address>` |
| Bonus: restock suggestions | `GET /api/restock-suggestions?store_id=...` lists products that will sell out within 30 minutes at the current speed, and how many units to bring. |

"Live" means it was also checked on the live link. There, 500 buyers for 100 units gave exactly 100 reservations.

## Setup

You need Node 26 and Docker.

1. Copy `.env.example` to `.env` and fill in real values. `.env` is never committed.
2. `npm install`
3. `docker compose up -d --wait` starts Postgres and Redis.
4. `npm run migrate` creates the tables.
5. In six terminals: `npm run start:inventory`, `npm run start:checkout`, `npm run start:catalog`, `npm run start:notification`, `npm run start:payment`, `npm run start:ops`

`npm test` runs all the tests. To run everything in containers like the server does:

```
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
npm run test:live -- http://localhost
npm run test:orders -- http://localhost
npm run test:flash -- http://localhost
```

## Test logins

There are no fixed logins. `POST /api/eval/setup` creates users and returns their tokens:

```
POST /api/eval/setup
{"store_id": "store-1", "product_id": "milk", "stock": 100, "users": 2}
```

Send a token as `Authorization: Bearer <token>`.

## Payments

After checkout, the mock provider waits `PAYMENT_DELAY_MS`, then sends a signed webhook.
The order then becomes `CONFIRMED` by itself.

| What happens | Hold | Order |
|---|---|---|
| Paid, and the hold is still there | sold | `CONFIRMED` |
| Payment failed | given back | `FAILED` |
| No result within `PAYMENT_TIMEOUT_SECONDS` | given back | `FAILED` |
| Paid after the hold ended | already given back | `REFUNDED` |

### Webhook format

`POST /api/payments/webhook`. This is exactly what our provider sends:

```json
{
  "event_id": "evt_3b0c6a52-7f0e-4c39-9a53-0d4f6a7f1c11",
  "order_id": "6f1f5b0a-3d2e-4f43-8a6e-2b8f6d1c9e10",
  "status": "succeeded",
  "amount_paise": 10000
}
```

`status` is `succeeded` or `failed`. The header proves who sent it:

```
X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

The secret is `PAYMENT_WEBHOOK_SECRET`. Webhooks more than 5 minutes old are refused.

Other senders can use these names too, at the top level or inside `data`:

| Meaning | Accepted |
|---|---|
| Order | `order_id`, `orderId` |
| Event (optional) | `event_id`, `eventId`, `id` |
| Result | `status`, or `type` if there is no status |
| Success | `succeeded`, `success`, `successful`, `paid`, `captured`, `completed` |
| Failure | `failed`, `failure`, `declined`, `canceled`, `cancelled` |

A `payment.` prefix is fine, as in `payment.succeeded`. Anything else gets a 400 and is logged,
and never confirms an order. Sending a webhook twice is safe.

### Demos

- **Failed payment:** send the header `X-Mock-Payment: fail` with `POST /api/checkout`.
- **Timeout:** send `X-Mock-Payment: none`. The provider never answers.
- **Refund:** make a payment fail as above, then send a success for the same order:
  `npm run webhook -- http://localhost <order id> succeeded`

## Events

A database trigger saves an event in `inventory.outbox` in the same transaction as every stock
change. A worker then sends waiting events to the Redis stream `stock-events`, oldest first.
If Redis is down, buying still works and the events wait. `/health` shows how many are waiting.

The catalog reads the stream and keeps its own product list. An event can arrive twice, so every
event has a version and the catalog skips any version it has already passed.

Checkout does the same with order results, through `checkout.outbox` and the stream `order-events`.
The notification service turns them into messages (`GET /api/notifications`). The event ID is the
primary key of the messages table, so an event that arrives twice still gives one message.

**Replay:** the outbox keeps every event, so the product lists can be rebuilt from nothing:

```
npm run rebuild -- http://localhost
```

This needs `ADMIN_TOKEN` in `.env` to match the server's. New events go ahead of replayed ones,
so buying and current stock are not held up. If Redis loses its data, the catalog and notification
services ask for a replay by themselves.

**Dead letters:** an event that fails 5 times is moved to the table `ops.dead_letters`, and the events behind it go
on. During a database outage nothing is moved, because saving there fails too, so everything waits. Fix the cause,
then send them again:

```
npm run dead-letters -- http://localhost
npm run dead-letters -- http://localhost replay
```

This needs the same `ADMIN_TOKEN`. An event that fails again comes back to the list.

Schemas are in [docs/asyncapi.yaml](docs/asyncapi.yaml).

## Handling a rush

**Product lists** are cached in memory per store. A stock event removes only that store's list, after
the new stock is saved, so the next reader gets fresh numbers. If many people ask at once, one loads
the list and the rest wait for it. The catalog also has its own database connections, so it never
queues behind reserves.

**Too much at once** gets a 429 with a `Retry-After` header, and nothing is changed:

- The line is too long: the request waited over 15 seconds (`MAX_WAIT_MS`).
- The database is stuck: nothing finished for 3 seconds. Newcomers are then refused at once.
- One user sends over 100 reserves or checkouts in 10 seconds (`USER_REQUESTS_PER_10S`).

Reserves can use at most 10 of the 20 database connections and checkouts 5, so buyers who already
hold units can still pay, and expired holds still go back to stock.

**Waiting room:** products set up with `"flash": true` need a pass to be reserved. Other products are
not affected. The app calls `POST /api/waiting-room` to take a number, asks again until it is ready,
and sends the pass as `X-Waiting-Room-Pass` with the reserve. Each line lets in
`WAITING_ROOM_PER_SECOND` buyers. If Redis is down there is no line, and everyone gets a pass.

## Logs and metrics

**Logs** are JSON, one object per line. Every line has the `service` and a `correlation_id`. The ID
follows a purchase through all services, the payment webhook, retries and the order event, so searching
for one ID shows the whole story. Clients can send `X-Correlation-Id` and get it back in every answer.
Stock events and refused requests (429) are not traced, to save CPU in a rush.

**Metrics** are the RED numbers: rate, errors and duration, for each service, route and status. They are
counted in memory and saved to `ops.request_counts` every 10 seconds, so the history survives restarts.
Durations include the wait at the gateway. The mock payment provider is not measured, and requests the
gateway fails to pass on (502) are not seen.

**The dashboard** at `/dashboard` shows the last 15 minutes, hour or day. It is open to everyone, because
it holds only counts. New numbers appear after 10 to 20 seconds. It stops refreshing after 30 minutes, so a
forgotten tab does not keep the free database awake.

## Chaos test

`npm run test:chaos` runs a sale on your machine (300 buyers, 200 units) and breaks things while people buy. It
needs Docker, takes about 30 seconds, and uses its own databases and ports.

| What we break | What should save us |
|---|---|
| Kill catalog, then notification, while they hold events they have not finished | Redis gives unconfirmed events again, and handling one twice changes nothing |
| Kill checkout while payments are on their way | Orders are in the database, the provider repeats its webhook, and a worker finishes what is left |
| Send an event that can never be handled | After 5 tries it goes to the dead letters, and the rest go on |
| Restart Redis, which forgets everything | The outbox still has every event, and the readers ask for a replay |

At the end it compares the numbers. One run on 26 Dec 2026:

```
 7.3s  KILLED catalog with 1 unfinished event(s) in its hands
11.8s  catalog is back and has finished them
12.6s  KILLED notification with 1 unfinished event(s) in its hands
17.1s  notification is back and has finished them
17.1s  KILLED checkout with 7 order(s) waiting for payment
20.7s  checkout is back
21.9s  RESTARTED Redis: all streams are gone
29.6s  Sale over: 230 orders, 70 sold out, 168 requests sent again
  ok   units sold = paid orders: 200 (expected 200)
  ok   stock shown in the catalog = real stock: 0 (expected 0)
  ok   messages = orders: 230 (expected 230)
PASS: nothing was lost, oversold or sent twice
```

There are more orders than units because about 10% of the payments fail on purpose, and those units are sold again.
To check the test itself, we broke the code in two ways: confirming events before handling them, and saving
messages without the event ID as key. It failed both times, as it should.

## AI ops

`/mcp` is an MCP server: it gives an AI tools to read our logs and metrics, so you can ask it "why did
checkout errors spike at 20:03?". The AI is whatever you use yourself, so running it costs us nothing
and needs no key. With Claude Code:

```
claude mcp add --transport http blinkut-ops https://blinkut-flash-sale-is9m.onrender.com/mcp
```

Any other AI app that supports remote MCP servers takes the same address, without a login. Times are India time.

| Tool | What it gives |
|---|---|
| `investigate` | The 20 minutes around a time: errors per minute, each route against the hour before, and the log lines grouped by kind |
| `get_metrics` | Requests, errors and response times for any period up to 24 hours |
| `search_logs` | Log lines by time, service, level or text |
| `follow_request` | Everything about one purchase, by correlation, order or reservation ID |

The tools collect facts and the AI draws the conclusion. We tried it by locking the reservations table
for 9 seconds during 30 checkouts. The tools showed 10 failed checkouts (503), each with "Could not reach
inventory: aborted due to timeout", and inventory saying "Caller stopped waiting for our answer". So
inventory was slow, not down.

**What it can see.** Warnings, errors, failed requests, restarts and order events are saved to `ops.logs`
every 10 seconds. Only fields we write ourselves are kept, and addresses, users and IDs are removed from
error texts, because the tools are public and an AI should not read text a visitor sent us. If the
database is down, up to 500 lines wait in memory. Failures at the gateway, or the whole site being
down, are not visible. In separate containers, lines of the payment mock and ops services are not saved.

## AI usage

See [AI_USAGE.md](AI_USAGE.md).
