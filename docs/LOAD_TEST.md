# Load test

Run on 26 Dec 2026 with k6, from a laptop, against the live site
(https://blinkut-flash-sale-is9m.onrender.com, commit 69a9e81). That is one free Render instance with
0.1 CPU and 512 MB running every service, a free Neon Postgres and a free Redis.

## Run it yourself

Needs Docker and Node, but not k6. Each run creates its own store and products.

```
npm run load -- -e BASE_URL=https://blinkut-flash-sale-is9m.onrender.com
npm run load -- -e BASE_URL=<address> -e BUYERS=100 -e UNITS=20      # Smaller
npm run load:limit -- -e BASE_URL=<address> -e STEPS=20,40,60
```

The site sleeps after 15 quiet minutes. Open /health first and wait for an answer.

## Flash sale (load/flashSale.js)

One minute with 20 product list views and 1 complete order per second. After 10 seconds, 500 buyers
try to reserve the same product at once, and there are 100 units.

| | Run 1 | Run 2 |
|---|---|---|
| Requests per second, whole run | 30.3 | 30.5 |
| Errors | 0% | 0% |
| p95, all requests | 4258 ms | 5044 ms |
| Units sold | 100 of 100 | 100 of 100 |
| **Oversold** | **0** | **0** |
| Orders finished | 100% | 100% |

| Median / p95 | Run 1 | Run 2 |
|---|---|---|
| Product list | 99 / 479 ms | 93 / 428 ms |
| The rush of 500 | 2975 / 6951 ms | 4352 / 6192 ms |
| Reserve, pay and check the order | 95 / 1241 ms | 94 / 2135 ms |

409 (sold out) and 429 (try again later) are correct answers, so they do not count as errors. There
were no 429s in these runs. The p95 is high because it is the wait of the 500 who arrive in the same
moment. The waiting room (`npm run test:flash`) is our answer to that, and this test does not use it.

Run again on 27 Dec 2026 with the final code (commit 4190c5a): 29.8 requests per second, 0% errors, p95 5056 ms,
100 of 100 sold, 0 oversold, and all orders finished.

## The limit (load/limit.js)

Reserves of one product at a steady rate, 10 seconds per step. There were no errors at any step.

| Reserves per second | Median | p95 |
|---|---|---|
| 20 | 87 ms | 157 ms |
| 40 | 98 ms | 147 ms |
| 60 | 107 ms | 979 ms |
| 80 | 133 ms | 650 ms |
| 100, first run | 139 ms | 292 ms |
| 100, second run | 1413 ms | 2336 ms |
| 150 | 2443 ms | 3449 ms |
| 200 | 4326 ms | 6837 ms |
| 250 | 7816 ms | 9088 ms |

So about 80 per second is comfortable. The two runs at 100 differ a lot, probably because Render
sometimes lets us use more than 0.1 CPU. From 150 on, requests arrive faster than we answer them and
the line grows. In that second run k6 could not send 1,172 of the planned requests, so its real rates
were lower than the table says.

## What limits us

The CPU. One reserve costs about 2.4 ms of it on the dev machine, gateway included. A profile showed
no single slow part: the time is spread over HTTP, the database driver, checking the token and logging.
Building the token key once instead of for every request saved about 5%.

The brief's 3,000 requests per second is far beyond this free server, and we have not tested it. The
way there: more copies of each service, which is possible because they keep no state that matters in
memory. After that, the next limit would be the single stock row of a hot product, since Postgres
changes a row one transaction at a time.
