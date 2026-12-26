# Blinkut Flash Sale: project brief

Solo project for India AI Open, Round 2 (Backend, Scale). AI tools are allowed; the author must understand every line.
Deadline: Sun 27 Dec 2026, 11:59 PM IST. Live link must stay up until 31 Jan 2027.
Scoring: 50% project, 50% a 20-minute walkthrough of the code.

## How to work
- One small step at a time, then stop. Explain it in plain words and ask 1-2 questions to check understanding.
- Author background: Java developer with some Node. Dev machine: Windows + WSL.
- Real commits every day. No secrets in the repo or its history: use .env (gitignored) and .env.example.
- Log AI use in AI_USAGE.md as we go.
- Mandatory items only score if they work on the live link, so deploy early and redeploy daily.
- Update the Status section below at the end of every session.

## Problem
500 dark stores. At 8 PM, 50,000 units of 20 hot products drop. Last year: 9% oversold, checkout fell over at 3,000 requests/second, app stock lagged by minutes.

## Services
- catalog: CQRS read model with caching
- inventory: source of truth per store and product, reservations with a TTL
- checkout: saga across inventory and payment
- event backbone with the outbox pattern
- notification worker

## API contract (automated tests use these, keep exactly)
- POST /api/eval/setup {"store_id","product_id","stock","users"} seeds stock, returns {"users":[{"id","token"}]}. Enabled by an env flag.
- POST /api/cart/reserve {"store_id","product_id","qty"} returns {"reservation_id"}. 409 when sold out, 429 with Retry-After when shedding load.
- POST /api/checkout {"reservation_id"} with Idempotency-Key returns the order with id and status.
- GET /api/orders/:id returns status (CONFIRMED once paid).
- GET /api/stores/:storeId/products
- POST /api/payments/webhook, header X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>. Secret comes from PAYMENT_WEBHOOK_SECRET in .env.

## Mandatory
- M1 Documented APIs (OpenAPI) and event schemas; auth between client and services.
- M2 Reserve, confirm, release with a TTL. Zero oversell under concurrency (tests hammer one product at one store).
- M3 Saga: reserve, payment (mock provider with delayed, signed, sometimes failing webhooks), confirm. Compensation on failures and timeouts. Idempotent everywhere.
- M4 Outbox (no dual writes), idempotent consumers, ordering per product, read model updated within seconds, replay from events.
- M5 Rate limiting, waiting room for flash products, backpressure, caching with correct invalidation. Catalog stays up when inventory is slow.
- M6 k6 load test on the deployment: requests/second, p95, error rate, oversell count 0. Organisers re-run a smaller version.
- M7 Structured logs with correlation IDs across services, RED metrics, dashboard, and an AI ops copilot or MCP server that answers "why did checkout errors spike at 20:03?" from logs and metrics.

Good to have: chaos test (kill a consumer mid-flow, show recovery); dead-letter queue with a replay tool.
Bonus: fulfil from nearest store with stock; restock suggestions; Kubernetes or Helm manifests.

## Points
Inventory 20, saga 15, outbox 15. 10 each: architecture, spike protection, load test, observability, engineering. Bonus up to 30, total capped at 100.

## Required docs
- README.md: setup, .env.example, test logins, feature status, AI usage log
- ARCHITECTURE.md: diagram, data model, trade-offs

## Stack
Node + TypeScript (Fastify), Postgres, Redis, Redis Streams. Hosting not chosen: check current free tier limits first.

## Plan
- Thu 24: schema (stores need lat/lng), eval/setup, atomic reserve, concurrency test, first deploy
- Fri 25: checkout saga, mock payment, webhook, idempotency, TTL sweeper. Extra: nearest store with stock, as a separate endpoint. Reserve must still return 409 when that store is sold out.
- Sat 26: outbox, streams, catalog read model, notifications, replay. Extra: DLQ with replay tool, chaos test, restock suggestions
- Sun 27: spike protection, load test on live, logs, metrics, AI ops, docs. Extra: Kubernetes manifests. Submit by 8 PM.
- Rule: don't start a day's extras until its core works on the live link.

## Status
- Repo created. WSL 3.0.5 and Docker Desktop working on the dev machine (hello-world container ran).
- Hosting decision (25 Dec): free only, no spending. Render (web service, Singapore, 512 MB, 0.1 CPU) plus Neon Postgres (Singapore). LIVE since 26 Dec at https://blinkut-flash-sale-is9m.onrender.com. Render sleeps after 15 idle minutes and takes about a minute to wake. Neon allows 100 CU-hours a month (400 hours at 0.25 CU), and our background loops keep it awake while Render is awake, so do not ping the site around the clock.
- Free hosting setup: render.yaml and the last stage of the Dockerfile. src/allInOne.ts runs all services in one process on separate ports, with Caddy in front. Tested on the dev machine at 512 MB and 0.1 CPU: 500 reserves for 100 units took 16 s, exactly 100 succeeded, 100 MB used. docker-compose.prod.yml still runs each service in its own container. Only the gateway is public in both.
- npm run test:live -- https://<address> runs 500 reserves for 100 units over real HTTP. npm run deploy is a git push: Render redeploys on every push to main once connected.
- docker-compose.yml runs Postgres 18 and Redis 8.12 locally with health checks; data survives recreating the containers.
- Dev machine is on Node 26.15.1 LTS. Node runs the .ts files directly; npm run typecheck checks types.
- Inventory schema is in db/migrations/001_inventory.sql, applied with npm run migrate.
- Inventory service has POST /api/eval/setup, with tests (npm test). Calling it again resets that product at that store.
- POST /api/cart/reserve takes stock and saves the reservation in one SQL statement (src/inventory/reserve.ts), with tests. test/concurrency.test.ts sends 500 reserves at once for 100 units: exactly 100 succeed. It runs in-process with 20 database connections, so use npm run test:live for real HTTP.
- Internal routes POST /internal/reservations/:id/confirm and /release (src/inventory/settle.ts) end a hold exactly once and are safe to repeat. They need the X-Service-Token header (SERVICE_TOKEN in .env). Tested, including both at once.
- TTL sweeper (src/inventory/sweeper.ts) runs inside the inventory service about every second and returns expired holds to stock. Tested, including racing with confirm.
- Checkout service (src/checkout, port 3001) has POST /api/checkout and GET /api/orders/:id. It owns the checkout schema and asks inventory about holds over HTTP. Repeats with the same Idempotency-Key return the same order, and a hold can have only one order.
- Checkout saga is done (src/checkout/saga.ts): payment result saved first, then confirm, release or refund. A worker finishes stuck orders, handles payment timeouts and resends unsent payment requests. Final statuses: CONFIRMED, FAILED, REFUNDED.
- Mock payment provider is src/payment (port 3002). Settings: PAYMENT_DELAY_MS, PAYMENT_FAILURE_RATE, PAYMENT_TIMEOUT_SECONDS. Force a failure with the header X-Mock-Payment: fail on checkout.
- The brief gives no webhook body format, so src/checkout/webhookFormat.ts accepts the common field names. Unknown statuses get a 400.
- docs/openapi.yaml and README.md cover every endpoint so far. Keep them updated with each piece.
- Checked live on 26 Dec: 500 reserves for 100 units gave exactly 100 (9 s), normal order CONFIRMED, forced failure FAILED, unsigned webhook 401, /internal 404. /health shows the running commit.
- Outbox is done for inventory: triggers in db/migrations/004_outbox.sql write a StockChanged event with every stock change, and src/shared/outbox.ts sends them to the Redis stream "stock-events" (one publisher at a time, at least once, in order per product). Each stock row has a version that goes up by one. Tested with Redis down. On Render, Redis is a free Key Value instance (Valkey 8, in memory only) defined in render.yaml.
- docs/asyncapi.yaml describes every event. /health shows events_waiting.
- Catalog service (src/catalog, port 3003) serves GET /api/stores/:storeId/products from catalog.products, built only from stock-events. src/shared/consumer.ts reads a stream with a consumer group and acks after handling, so events can repeat; the version check makes that safe. test:live now also checks that the product list reaches 0.
- Replay: POST /api/admin/catalog/rebuild (X-Admin-Token, npm run rebuild -- <address>) wipes catalog.products and marks all outbox events unsent. New events go ahead of replayed ones. The catalog also asks for a replay by itself when its consumer group is missing (Redis lost its data). Tested with 50,000 events at 0.1 CPU while 500 people bought: 45 s, nothing wrong, current stock still shown in 0.1 s.
- Gateway keeps at most 100 connections per service and queues the rest. Without that, a rush on a busy server gave 502s (dial timeout after 3 s).
- npm test runs at most 4 files at once, because each can open 20 database connections and Postgres allows 100.
- Order events: a trigger on checkout.orders (db/migrations/007_order_events.sql) writes OrderConfirmed, OrderFailed or OrderRefunded to checkout.outbox, sent to the stream "order-events". The notification service (src/notification, port 3004) keeps one message per event_id and serves GET /api/notifications for the logged-in buyer. Sending is mocked: saving the message is the delivery. src/shared/replay.ts now serves both outboxes.
- npm run test:orders -- <address> checks a paid and a failed order with one message each, over real HTTP.
- M4 core is complete.
- Catalog cache (src/catalog/cache.ts): product lists in memory per store, removed by stock events after the save, 5 s age limit as a safety net, at most 1000 stores. The catalog has its own pool of 5 connections (src/catalog/db.ts). Measured at 0.1 CPU: with inventory frozen for 6.7 s, lists still took 4 ms (p50). In a 500-buyer rush, reads went from 7/s to 13-28/s; the CPU is the limit there.
- The first request after Render sleeps can take over 20 s or get one 502. Wake the site before demos.
- Rate limits and backpressure (src/shared/overload.ts), on reserve and checkout, all answering 429 with Retry-After: refuseLate (over 15 s since the gateway stamped X-Request-Start), Gate (10 reserves or 5 checkouts at once; if nothing finishes for 3 s, waiters and newcomers are refused), UserLimiter (100 requests per 10 s per user, counted in memory, so per process).
- Why 15 s: at 0.1 CPU, receiving a request costs about half as much as serving it. With a 5 s limit, 2,000 one-shot buyers for 1,000 units sold only 127; with 15 s, 733. 500 buyers for 100 units gives no 429s. With the database frozen for 12 s, 490 of 500 got a 429 within 6 s.
- src/shared/app.ts creates every service's Fastify app and writes one log line per finished request (none for 429 or /health). M7 builds on this.
- Waiting room (src/catalog/waitingRoom.ts): POST /api/waiting-room in the catalog service. Only for products set up with the optional "flash": true in eval/setup; all others work without a pass, so the contract is unchanged. A Redis script gives each user a number and moves the "now serving" number by WAITING_ROOM_PER_SECOND (default 10). When it is your turn you get a signed pass (src/shared/pass.ts, 120 s, one user, one product), which reserve checks without asking anyone; without it a flash product answers 403. Redis down: everyone gets a pass.
- Measured at 0.1 CPU with 500 buyers for 100 units: at 30/s 477 buyers reached reserve, at 10/s only 137, and the sale took no longer. npm run test:flash -- <address> [buyers] [units].
- M5 core is complete.
- M6 is complete: k6 scripts in load/ (npm run load, npm run load:limit, k6 runs in Docker), results in docs/LOAD_TEST.md. Live: 0 oversold, 0% errors, about 80 reserves/s comfortable, slower but no errors up to 250/s. The limit is CPU, about 2.4 ms per reserve, spread over many parts.
- src/shared/signingKey.ts builds the token key once (about 5% less CPU per reserve).
- Logs (src/shared/app.ts, src/shared/correlation.ts): JSON lines with service and correlation_id. The ID comes from X-Correlation-Id or is made new, lives in AsyncLocalStorage (like the MDC in Java), and goes along in calls to other services. checkout.orders stores it, so late webhooks, the worker and order events log under the same ID. Stock events do not carry it.
- Unexpected errors: logged as "Unexpected error" with the details, and the buyer gets a 500 with only the correlation_id. (From the rate limit change until this one, these errors were not logged at all.)
- RED metrics (src/shared/metrics.ts): counted in memory per service, route and status, saved to ops.request_counts every 10 s as new rows. 12 duration buckets give an estimated p95. The payment mock is not measured. No measurable CPU cost.
- Dashboard: src/ops (port 3005) serves /dashboard (one HTML file, no libraries) and GET /api/ops/metrics?minutes=15|60|1440, read from ops.request_counts (src/ops/readMetrics.ts), cached 5 s, open to everyone. The bare address redirects there. It does not measure itself.
- Fixed with it: error answers from checkout (503, 404, 409, 422) were logged and counted as 429, because awaiting a Fastify reply gives undefined, which looked like "no turn at the gate". Buyers always got the right answer. The test needs a real connection, inject() does not show it.
- PAYMENT_FAILURE_RATE is 0 everywhere, so no check fails by chance. Use X-Mock-Payment: fail for demos.
- After changing render.yaml, wait a few minutes before load testing. On 26 Dec one live run had 15% errors that never reached our services, right after such a change. Startup probes suggest a second restart. Two later runs had 0%.
- Saved logs (src/shared/logBuffer.ts, savedLogs.ts): the logger keeps important lines (warn, error, 5xx, order events, "Service started") in memory, at most 500, and saves them to ops.logs every 10 s with the metrics. Only a fixed list of fields is kept and error texts are cleaned, because the tools below are public. The payment mock has no database access, so its lines are only saved in all-in-one mode.
- AI ops is an MCP server at /mcp in the ops service (src/ops/mcp.ts, official library @modelcontextprotocol/server). Tools, all read-only: investigate, get_metrics, search_logs, follow_request. The AI is the caller's own, so it costs nothing. Times are India time (src/ops/time.ts). investigate gives facts side by side and leaves the conclusion to the AI. Limit: 30 requests per 10 s for everyone together.
- Tested with a real outage on the local copy (reservations table locked for 9 s): the tools show "Could not reach inventory ... timeout" on checkout and "Caller stopped waiting for our answer" on inventory, so slow and not down. No measurable CPU cost per reserve.
- .mcp.json points AI tools that open this repo to the live server.
- M7 is complete.
- ARCHITECTURE.md is written (diagrams in Mermaid, which GitHub draws). Update it when the design changes.
- Nearest store is done (src/inventory/nearestStores.ts): GET /api/products/:productId/nearest-stores with store_id or lat and lng, optional qty and max_km (default 10). At most 3 stores. Straight-line distance in SQL, about 0.5 ms with 500 stores. eval/setup accepts optional lat and lng; without them a new store is in central Bengaluru. Own gate of 3 connections. npm run test:nearest -- <address>.
- Chaos test is done (scripts/chaos.ts, npm run test:chaos, about 30 s, local only): own Postgres and Redis containers and ports 13000-13004. It locks a consumer's table so the kill lands between receiving and acking, kills checkout with payments under way, and restarts Redis without saved data. Passed 3 of 3 runs. It fails, as it should, with ack before handling and with notifications without the event ID as key.
- Dead-letter queue is done: src/shared/consumer.ts retries a failing batch, and from the 5th try (Redis counts them) handles its events one by one and moves broken ones to ops.dead_letters. In a database outage saving there fails too, so nothing is moved. src/ops/deadLetters.ts lists and replays them (X-Admin-Token), npm run dead-letters -- <address> [replay]. The ops service now needs SERVICE_TOKEN, and REDIS_HOST and ADMIN_TOKEN for this tool. The chaos test also sends a broken event.
- Restock suggestions are done (src/inventory/restock.ts): GET /api/restock-suggestions?store_id=, optional window_minutes (default 60) and cover_minutes (default 30). Speed = units held or sold in the window per minute, counting at least 10 minutes, and until the last hold if sold out. Gate of 1. BRIN index with autosummarize (014): no measurable cost per insert, 2 ms with 200k reservations.
- Final check on 27 Dec: 28 checks of the API contract pass on the live site and on a fresh clone in separate containers, the load test passes on live, and the git history holds no secrets. Every extra is done except Kubernetes manifests.
- Next: submit, then the walkthrough practice (7 parts, part 2 is waiting for the author's answers).
