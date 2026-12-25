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

const start = performance.now();
const replies = await Promise.all(
  users.map(async ({ token }) => {
    const response = await post("/api/cart/reserve", { ...item, qty: 1 }, token);
    const body = (await response.json()) as { reservation_id?: string };
    return { status: response.status, id: body.reservation_id };
  }),
);
const seconds = ((performance.now() - start) / 1000).toFixed(2);

const winners = replies.filter((reply) => reply.status === 200);
const soldOut = replies.filter((reply) => reply.status === 409);
console.log(`${BUYERS} requests in ${seconds}s: ${winners.length} reserved, ${soldOut.length} sold out`);

assert.equal(winners.length, STOCK);
assert.equal(soldOut.length, BUYERS - STOCK);
assert.equal(new Set(winners.map((reply) => reply.id)).size, STOCK, "reservation IDs must be unique");
console.log("PASS: exactly 100 of 500 succeeded, so nothing was oversold");
