# Architecture

A flash sale puts thousands of buyers on a few products at the same second. Three rules shaped this design:

1. **Never sell more than we have.** One database decides about stock, in one statement.
2. **Never lose a payment or an event.** Save first, act second, and make every step safe to repeat.
3. **When it is too busy, say so quickly.** A clear "try again" is better than a timeout.

## Overview

```mermaid
flowchart LR
  buyer([Buyer]) --> gw[Gateway<br/>Caddy]
  ai([AI assistant]) --> gw
  gw --> inv[inventory<br/>owns the stock]
  gw --> chk[checkout<br/>orders and saga]
  gw --> cat[catalog<br/>product lists,<br/>waiting room]
  gw --> ntf[notification<br/>messages to buyers]
  gw --> ops[ops<br/>dashboard, AI tools]
  chk -- "read, confirm or release a hold" --> inv
  chk -- "pay, refund" --> pay[payment<br/>mock provider]
  pay -- "signed webhook" --> chk
  inv -- "stock-events" --> redis[(Redis Streams)]
  chk -- "order-events" --> redis
  redis -- "stock-events" --> cat
  redis -- "order-events" --> ntf
```

| Service | Job | Its own tables |
|---|---|---|
| inventory | Source of truth for stock. Reserve, confirm, release, expire. | `inventory.*` |
| checkout | Turns a hold into an order and runs the payment steps. | `checkout.*` |
| payment | Mock provider: answers later, by signed webhook, and can fail. | none (memory) |
| catalog | Product lists from its own copy of the stock. Waiting room. | `catalog.*` |
| notification | One message per order event. | `notification.*` |
| ops | Dashboard, AI tools and the dead-letter tool. | reads `ops.*`, which the other services write |

Services never read each other's tables. They use HTTP when they need an answer now, and events when
the other side only needs to know. Only the gateway is public, and `/internal/...` is not routed.

**On the live site** all services run in one Node process on separate ports, with the gateway in front,
because the free server has 512 MB and 0.1 CPU (`src/allInOne.ts`). They still talk over HTTP and Redis.
`docker-compose.prod.yml` runs the same code with one container per service.

## Reserving: why it cannot oversell

`src/inventory/reserve.ts`. Taking the units and saving the hold is one SQL statement. The core of it:

```sql
UPDATE inventory.stock SET available = available - 1, reserved = reserved + 1
WHERE store_id = 's1' AND product_id = 'milk' AND available >= 1
```

- An `UPDATE` locks the row. When two buyers want the last unit, the second waits for the first.
- After waiting, Postgres checks `available >= 1` again on the new value. It is now 0, so nothing changes
  and that buyer gets a 409.
- As a second line of defence, the table refuses negative numbers and requires
  `total = available + reserved + sold`.

**Sold out at one store?** `GET /api/products/:id/nearest-stores` (`src/inventory/nearestStores.ts`) suggests up to
three stores with stock, nearest first. It only suggests: the buyer reserves there with the same statement, so it
cannot oversell either. It may use 3 of the 20 database connections, so a crowd that searches cannot slow down reserves.

**What to restock?** `GET /api/restock-suggestions` (`src/inventory/restock.ts`) takes the units reserved in the last
hour, works out the speed per minute, and suggests enough for the next 30 minutes. For a sold out product the clock
stops at the last hold, because nobody could buy after that. It is a simple estimate: it assumes sales go on at the
same speed, and buyers who got a 409 are not counted. The search uses a BRIN index, which adds almost nothing to the
cost of a reserve.

A hold ends exactly once:

```mermaid
stateDiagram-v2
  [*] --> HELD: reserve
  HELD --> CONFIRMED: paid, units become sold
  HELD --> RELEASED: payment failed, units go back
  HELD --> EXPIRED: time is up, units go back
```

Each change says `WHERE status = 'HELD'`, so if two arrive together only one wins. A sweeper looks for expired
holds about every second.

## Checkout saga

`src/checkout/saga.ts`. A purchase touches inventory, checkout and payment, and no transaction can cover all
three. So it is a row of small steps, each with a way to undo it.

```mermaid
sequenceDiagram
  participant B as Buyer
  participant C as checkout
  participant I as inventory
  participant P as payment
  B->>I: reserve
  I-->>B: reservation_id
  B->>C: checkout (Idempotency-Key)
  C->>I: is this hold still active?
  C->>C: save order, PENDING_PAYMENT
  C-->>B: order
  C->>P: charge
  P-->>C: signed webhook, later
  C->>C: save the payment result
  alt paid
    C->>I: confirm hold
    C->>C: CONFIRMED
  else failed or timed out
    C->>I: release hold
    C->>C: FAILED
  else paid, but the hold had ended
    C->>P: refund
    C->>C: REFUNDED
  end
```

**The payment result is saved before we act on it.** If we crash in between, a worker finds the unfinished
order and continues. The same worker resends lost payment requests and gives up after 60 seconds without
a result.

What makes repeats safe:

| Repeated | Protection |
|---|---|
| Checkout request | Unique `(user_id, idempotency_key)`: returns the first order |
| Second order for one hold | Unique `reservation_id` |
| Webhook | Events already handled are in `checkout.payment_events`, and "failed" never overwrites "paid" |
| Confirm or release | Only a `HELD` hold changes. Asking again gives the same answer |
| Charge or refund | The provider does each once per order ID |

## Events: outbox, order and replay

```mermaid
flowchart LR
  subgraph tx [One database transaction]
    s[Stock row changes] --> t[Trigger saves the event<br/>in inventory.outbox]
  end
  t --> p[Publisher<br/>one at a time]
  p --> r[(Redis stream)]
  r --> c[Catalog applies it<br/>if the version is newer]
  c --> d[(catalog.products)]
```

- **No dual write.** Writing to the database and to Redis separately could fail halfway. Here the event is
  part of the same transaction as the change. A trigger writes it, so no code path can forget it.
- **At least once.** The publisher sends first and marks as sent second. A crash can cause a repeat, never
  a loss. Readers acknowledge only after handling.
- **Safe repeats.** Every stock row has a `version` that goes up by one, and the catalog ignores versions it
  has already passed. Notifications use the event ID as primary key, so each event gives one message.
- **Order per product.** The row lock puts changes to one product in order, one publisher sends them in that
  order, and one reader applies them.
- **Full state.** An event holds the new numbers, not the difference, so the next event corrects a missed one.
- **Replay.** The outbox keeps every event. A rebuild empties `catalog.products` and sends them all again,
  with new events going first. If Redis loses its data, the readers ask for a replay themselves.
- **Dead letters.** One broken event would block its stream forever, because it keeps coming back. After 5 tries it
  moves to `ops.dead_letters`, where the owner can look at it and send it again. That table is in Postgres on purpose:
  in a database outage saving there fails too, so good events are not moved by mistake. Until it is replayed, the
  catalog can show an old number for that one product, but only until its next event.

We test this by killing services in the middle of a sale: see [Chaos test](README.md#chaos-test).

Checkout has its own outbox that works the same way. Formats: [docs/asyncapi.yaml](docs/asyncapi.yaml).

## Surviving the rush

| Layer | What it does |
|---|---|
| Gateway | At most 100 connections per service. The rest wait in line. |
| Waiting room | For flash products: a number in line, then a signed pass for 120 seconds. Ten buyers per second by default. |
| Too late | A request that waited over 15 seconds gets a 429. |
| Per user | 100 requests per 10 seconds. |
| Gate | At most 10 reserves and 5 checkouts at once per process. If nothing finishes for 3 seconds, the rest get a 429. |
| Catalog cache | Lists stay in memory and are removed when a stock event arrives, or after 5 seconds. |

Reserves can use only half of the 20 database connections, so buyers who already have a hold can still pay.

**The catalog stays up when inventory is slow**, because it never asks inventory: it has its own table and
its own connections. With inventory frozen for 6.7 seconds, lists still took 4 ms (median, local copy with
0.1 CPU). They do share one Postgres server, so a full database outage affects both.

## Data model

```mermaid
erDiagram
  STORES ||--o{ STOCK : has
  PRODUCTS ||--o{ STOCK : "is in"
  STOCK ||--o{ RESERVATIONS : "is held by"
  RESERVATIONS |o..o| ORDERS : "ID only, other service"
  ORDERS ||--o{ PAYMENT_EVENTS : receives
  STOCK {
    text store_id PK
    text product_id PK
    int total
    int available
    int reserved
    int sold
    bigint version
    boolean flash
  }
  RESERVATIONS {
    uuid id PK
    text user_id
    int qty
    text status
    timestamptz expires_at
  }
  ORDERS {
    uuid id PK
    text user_id
    text idempotency_key
    uuid reservation_id
    bigint total_paise
    text status
    text payment_status
    text correlation_id
  }
  PAYMENT_EVENTS {
    uuid order_id PK
    text event_id PK
    text outcome PK
  }
```

Also: `inventory.outbox` and `checkout.outbox` (events), `catalog.products` (read model),
`notification.notifications`, `ops.request_counts`, `ops.logs` and `ops.dead_letters`. Money is whole paise, so there are no
rounding errors. The full schema with comments is in [db/migrations](db/migrations).

## Security

- **Buyers** send a signed token. An order or hold of someone else looks the same as one that does not exist.
- **Between services** every internal call carries a secret token, and the gateway does not route those paths.
- **Webhooks** are signed over the time and the exact body. Wrong signatures, and ones over 5 minutes old, get a 401.
- **Secrets** come from the environment and are never in the repo.

## Seeing what happens

One correlation ID follows a purchase through all services, the webhook and the order event. Services save
request counts and important log lines every 10 seconds (the mock provider is not counted). The dashboard and the AI tools read those.
See [Logs and metrics](README.md#logs-and-metrics) and [AI ops](README.md#ai-ops).

## Decisions and their price

| We chose | Because | The price |
|---|---|---|
| Stock in Postgres, not in Redis | One place decides, and it survives a crash | Changes to one product happen one at a time, which limits a very hot product |
| Hold first, pay later | Nobody pays for something that is gone | Units are unavailable for up to 5 minutes if a buyer walks away |
| Orchestrated saga (checkout leads) | All steps are readable in one file | Checkout must know the other services |
| Outbox with triggers | Impossible to forget an event | Part of the logic lives in SQL |
| Redis Streams, not Kafka | Free, small, has consumer groups | Free Redis is memory only, so we rely on the outbox for recovery |
| One reader per stream | Simple, and keeps the order | To go faster we would split the stream by product |
| Catalog built from events | Fast, and independent of inventory | A moment behind. The reserve always checks the real stock |
| Nearest store is a suggestion, not automatic | The buyer sees that delivery comes from further away, and reserve keeps its simple 409 | One extra request, and that store can sell out in between |
| One Postgres server, one schema per service | Free, and the split stays clean | One database outage stops everything |

## Known limits

- **Speed.** The free server handles about 80 reserves per second comfortably, and up to 250 with long waits but no
  errors ([load test](docs/LOAD_TEST.md)). We have not reached or tested the 3,000 per second in the brief. The
  way there is more CPU and more copies of each service. After that the stock row of a hot product is the limit,
  and splitting its units over several rows would be the next step.
- **Sleep.** The free server sleeps after 15 quiet minutes and takes about a minute to wake. Expired holds are
  returned when it wakes.
- **Copies.** Limits per user, gates and the list cache are in memory, so each copy of a service has its own.
- **A late payment on an expired hold** still counts if the sweeper has not reached the hold yet. That is safe, because
  the units were still set aside.
- **The mock provider** forgets payments when it restarts. The order then times out and the units go back.
- **Notifications** are only saved, not sent by SMS or email.
- **`/api/eval/setup`** resets stock and is open while `EVAL_ENABLED` is true, because the judges' tests need it.
- **Growing tables.** Old events, logs and counts are never deleted. Fine for this contest, not for years.
