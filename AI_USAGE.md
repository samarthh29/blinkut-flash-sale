# AI usage log

Tool: Claude Code (Anthropic).

| Date | What AI was used for |
|---|---|
| 23 Dec 2026 | Diagnosed and fixed the WSL and Docker setup. Compared free hosting options. |
| 24 Dec 2026 | Wrote `docker-compose.yml` and `.env.example`, and explained them. |
| 24 Dec 2026 | Wrote the inventory schema, tested its constraints, and explained it. |
| 25 Dec 2026 | Moved the dev machine to Node LTS. Wrote the migration runner, `POST /api/eval/setup` and its tests, and explained them. |
| 25 Dec 2026 | Wrote `POST /api/cart/reserve`, token checking and tests, and explained them. |
| 25 Dec 2026 | Wrote the 500-buyer concurrency test, and checked that it fails against a read-then-write version of reserve. |
| 25 Dec 2026 | Wrote confirm and release for reservations, the service token check, and tests. |
| 25 Dec 2026 | Wrote the Dockerfile, server compose file, gateway config, live oversell test and deploy command. |
| 25 Dec 2026 | Wrote the TTL sweeper and its tests. |
| 25 Dec 2026 | Wrote the checkout service (orders, Idempotency-Key) and its tests. |
| 25 Dec 2026 | Wrote the mock payment provider, signed webhook, saga (confirm, release, refund, timeouts), tests, OpenAPI file and README. |
| 25 Dec 2026 | Made all services run in one free container (allInOne.ts, render.yaml, Dockerfile stage) and tested it at 512 MB and 0.1 CPU. |
| 26 Dec 2026 | Guided the Neon and Render setup, tested the live link, and made `/health` show the running commit. |
| 26 Dec 2026 | Wrote the outbox (triggers, publisher to Redis Streams), its tests and the AsyncAPI file. |
| 26 Dec 2026 | Wrote the catalog service, the stream consumer and their tests. |
| 26 Dec 2026 | Wrote event replay and the catalog rebuild command. Found and fixed gateway 502s under load and too many test connections. |
| 26 Dec 2026 | Wrote order events, the notification service, the live order test and their tests. |
| 26 Dec 2026 | Wrote the catalog cache and its tests, and measured it during a rush and with inventory frozen. |
| 26 Dec 2026 | Wrote rate limits and backpressure with tests. Measured three versions in a 2,000-buyer rush and changed the rules based on the results. |
| 26 Dec 2026 | Wrote the waiting room, passes, the flash sale script and their tests. Chose the entry speed by measuring. |
| 26 Dec 2026 | Wrote the k6 load tests, ran them on the live site, profiled the server and wrote up the results. |
| 26 Dec 2026 | Wrote correlation IDs, request metrics and their tests. Found and fixed unexpected errors that were not logged. |
| 26 Dec 2026 | Wrote the dashboard, its API and tests. It showed that failed checkouts were counted as "too busy", which is now fixed and tested. |
| 26 Dec 2026 | Wrote the saved logs and the MCP server for AI ops, with tests. Tested them on an outage we caused on purpose. |
| 26 Dec 2026 | Wrote ARCHITECTURE.md from the code and the measurements. |
| 26 Dec 2026 | Wrote the nearest store search with tests and a rush script across three stores. |
| 26 Dec 2026 | Wrote the chaos test, and checked it by breaking the code on purpose. |
| 26 Dec 2026 | Wrote the dead-letter queue, its replay tool and tests. |
| 27 Dec 2026 | Wrote the restock suggestions and tests. |
| 27 Dec 2026 | Checked the live site and a fresh clone against the brief, and updated the docs. |
