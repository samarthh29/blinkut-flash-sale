// Sends 500 reserves at once for 100 units to a running deployment, over real HTTP.
// Usage: npm run test:live -- http://<server address>
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const STOCK = 100;
const BUYERS = 500;

const baseUrl = process.argv[2]?.replace(/\/$/, "");
if (!baseUrl) throw new Error("Usage: npm run test:live -- http://<server address>");

const post = (path: string, body: object, token?: string) =>
  fetch(baseUrl + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });

// A new store and product each run, so real data is never touched.
const run = randomUUID();
const item = { store_id: `live-test-store-${run}`, product_id: `live-test-product-${run}` };

const setup = await post("/api/eval/setup", { ...item, stock: STOCK, users: BUYERS });
assert.equal(setup.status, 200, "eval/setup failed. Is EVAL_ENABLED=true on the server?");
const { users } = (await setup.json()) as { users: { id: string; token: string }[] };

let tooBusy = 0;
const start = performance.now();
const replies = await Promise.all(
  users.map(async ({ token }) => {
    let response = await post("/api/cart/reserve", { ...item, qty: 1 }, token);
    // "Too busy" is a normal answer in a rush. Wait as long as we are told, like a real app.
    while (response.status === 429) {
      tooBusy++;
      await new Promise((resolve) =>
        setTimeout(resolve, Number(response.headers.get("retry-after")) * 1000),
      );
      response = await post("/api/cart/reserve", { ...item, qty: 1 }, token);
    }
    const body = (await response.json()) as { reservation_id?: string };
    return { status: response.status, id: body.reservation_id };
  }),
);
const seconds = ((performance.now() - start) / 1000).toFixed(2);

const winners = replies.filter((reply) => reply.status === 200);
const soldOut = replies.filter((reply) => reply.status === 409);
console.log(`${BUYERS} requests in ${seconds}s: ${winners.length} reserved, ${soldOut.length} sold out, ${tooBusy} told to try again`);

assert.equal(winners.length, STOCK);
assert.equal(soldOut.length, BUYERS - STOCK);
assert.equal(new Set(winners.map((reply) => reply.id)).size, STOCK, "reservation IDs must be unique");
console.log("PASS: exactly 100 of 500 succeeded, so nothing was oversold");

// The app's product list is updated from events, so it may need a moment to show 0 left.
const MAX_WAIT_SECONDS = 15;
const waitStart = performance.now();
let waited = 0;
let shown: number | undefined;
do {
  const response = await fetch(`${baseUrl}/api/stores/${item.store_id}/products`);
  const list = (await response.json()) as { products?: { available: number }[] };
  shown = list.products?.[0]?.available;
  waited = (performance.now() - waitStart) / 1000;
  if (shown !== 0) await new Promise((resolve) => setTimeout(resolve, 100));
} while (shown !== 0 && waited < MAX_WAIT_SECONDS);

assert.equal(shown, 0, `the product list still shows ${shown} after ${MAX_WAIT_SECONDS}s`);
console.log(`PASS: the product list showed 0 left ${waited.toFixed(1)}s after the last reply`);
