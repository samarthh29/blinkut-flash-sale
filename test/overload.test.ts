import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/shared/db.ts";
import { Gate, UserLimiter } from "../src/shared/overload.ts";
import { deleteTestData, newTestIds, readStock } from "./helpers.ts";

const app = buildApp({ evalEnabled: true, logger: false });
const { store_id, product_id } = newTestIds();
let tokens: string[];

before(async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: 500, users: 30 },
  });
  tokens = response.json().users.map((user: { token: string }) => user.token);
});

after(async () => {
  await deleteTestData(store_id, product_id);
  await app.close();
  await pool.end();
});

const reserve = (token: string, waitedMs = 0) =>
  app.inject({
    method: "POST",
    url: "/api/cart/reserve",
    headers: { authorization: `Bearer ${token}`, "x-request-start": String(Date.now() - waitedMs) },
    body: { store_id, product_id, qty: 1 },
  });

test("the gate runs a few at a time, in order, and frees its place after an error", async () => {
  const gate = new Gate(2);
  const order: number[] = [];
  let active = 0;
  let most = 0;
  const work = (i: number) => async () => {
    order.push(i);
    most = Math.max(most, ++active);
    await sleep(5);
    active--;
    if (i === 3) throw new Error("oops");
    return i;
  };
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) => gate.run(work(i))),
  );
  assert.equal(most, 2);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 9);
  assert.equal(await gate.run(async () => "still works"), "still works");
});

test("when the work is stuck, waiters give up and newcomers are refused at once", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const gate = new Gate(1);
  let finish = () => {};
  const stuck = gate.run(() => new Promise<void>((resolve) => (finish = resolve)));
  let ran = false;
  const waiter = gate.run(async () => (ran = true));
  t.mock.timers.tick(3001);
  assert.equal(await waiter, undefined);
  assert.equal(await gate.run(async () => (ran = true)), undefined); // No waiting this time.

  finish();
  await stuck;
  assert.equal(ran, false);
  assert.equal(await gate.run(async () => "open again"), "open again");
});

test("a user over the limit waits for the next window, and others are not affected", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const limiter = new UserLimiter(3);
  assert.deepEqual([1, 2, 3, 4].map(() => limiter.check("bot")), [0, 0, 0, 10]);
  assert.equal(limiter.check("buyer"), 0);
  t.mock.timers.tick(7500);
  assert.equal(limiter.check("bot"), 3);
  t.mock.timers.tick(2500);
  assert.equal(limiter.check("bot"), 0);
});

test("a reserve that waited too long at the gateway gets a 429 and takes nothing", async () => {
  const before = await readStock(store_id, product_id);
  const response = await reserve(tokens[0]!, 15_100);
  assert.equal(response.statusCode, 429);
  assert.match(String(response.headers["retry-after"]), /^[123]$/);
  assert.deepEqual(await readStock(store_id, product_id), before);
});

test("with the database stuck, extra buyers get a 429 and other work goes on", async () => {
  const before = await readStock(store_id, product_id);
  const db = await pool.connect();
  await db.query("BEGIN");
  await db.query("SELECT 1 FROM inventory.stock WHERE store_id = $1 FOR UPDATE", [store_id]);

  const stuck = tokens.slice(0, 10).map((token) => reserve(token)); // These fill the gate.
  await sleep(100);
  const start = performance.now();
  const refused = await Promise.all(tokens.slice(10, 29).map((token) => reserve(token)));
  assert.deepEqual(new Set(refused.map((response) => response.statusCode)), new Set([429]));
  await pool.query("SELECT 1"); // Connections are left for confirms, the sweeper and so on.
  assert.ok(performance.now() - start < 4000); // The gate gives up after 3 seconds.

  const newcomer = performance.now();
  assert.equal((await reserve(tokens[29]!)).statusCode, 429);
  assert.ok(performance.now() - newcomer < 500);

  await db.query("COMMIT");
  db.release();
  const served = await Promise.all(stuck);
  assert.deepEqual(new Set(served.map((response) => response.statusCode)), new Set([200]));
  const now = await readStock(store_id, product_id);
  assert.equal(now.reserved, before.reserved + 10); // The refused ones took nothing.
});

test("one user sending too much gets a 429, while another can still buy", async () => {
  const replies = await Promise.all(Array.from({ length: 120 }, () => reserve(tokens[1]!)));
  const refused = replies.filter((response) => response.statusCode === 429);
  assert.ok(refused.length >= 20, `only ${refused.length} refused`);
  assert.ok(Number(refused[0]!.headers["retry-after"]) >= 1);
  assert.equal((await reserve(tokens[2]!)).statusCode, 200);
});
