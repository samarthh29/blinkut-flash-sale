import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { buildApp as buildCatalog } from "../src/catalog/app.ts";
import { applyStockEvents } from "../src/catalog/applyEvents.ts";
import { WaitingRoom } from "../src/catalog/waitingRoom.ts";
import { buildApp as buildInventory } from "../src/inventory/app.ts";
import { consumeBatch } from "../src/shared/consumer.ts";
import { pool } from "../src/shared/db.ts";
import { sendToStream } from "../src/shared/outbox.ts";
import type { Event } from "../src/shared/outbox.ts";
import { connectRedis } from "../src/shared/redis.ts";
import { deleteTestData, newTestIds } from "./helpers.ts";

// Stands in for inventory: "replay" sends whatever a test put in this list.
let history: Event[] = [];
const replay = async () => {
  await send(history);
  return history.length;
};
const redis = connectRedis(console);
const room = new WaitingRoom(redis);
const catalog = buildCatalog({ replay, room, adminToken: "test-admin", logger: false });
const inventory = buildInventory({ evalEnabled: true, logger: false });
let ids: { store_id: string; product_id: string };
let stream: string;

beforeEach(() => {
  ids = newTestIds();
  stream = `test-stream-${randomUUID()}`;
  history = [];
});

after(async () => {
  await redis.close();
  await catalog.close();
  await inventory.close();
  await pool.end();
});

function event(version: number, available: number): Event {
  return {
    event_id: `test-${version}`,
    type: "StockChanged",
    occurred_at: new Date().toISOString(),
    data: { ...ids, product_name: "Milk", price_paise: 5000, available, version },
  };
}

async function products(store_id = ids.store_id) {
  const response = await catalog.inject({ url: `/api/stores/${store_id}/products` });
  assert.equal(response.statusCode, 200);
  return response.json().products;
}

const send = (events: Event[]) => sendToStream(redis, stream)(events);

// Reads until the group exists and one batch has been handled.
async function consume(handle = applyStockEvents) {
  const consumer = { stream, group: "catalog", handle, onNewGroup: replay };
  while ((await consumeBatch(redis, consumer)) === 0);
}

test("real stock changes show up in the product list", async (t) => {
  t.after(() => Promise.all([redis.del(stream), deleteTestData(ids.store_id, ids.product_id)]));
  const setup = await inventory.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { ...ids, stock: 10, users: 1 },
  });
  await inventory.inject({
    method: "POST",
    url: "/api/cart/reserve",
    headers: { authorization: `Bearer ${setup.json().users[0].token}` },
    body: { ...ids, qty: 4 },
  });

  // Take our events from the outbox. outbox.test.ts covers the publisher itself.
  const { rows } = await pool.query(
    "SELECT type, data, created_at AS occurred_at FROM inventory.outbox WHERE data->>'store_id' = $1 ORDER BY id",
    [ids.store_id],
  );
  await send(rows);
  await consume();

  const [product, ...others] = await products();
  assert.equal(others.length, 0);
  assert.equal(product.product_id, ids.product_id);
  assert.equal(product.available, 6);
  assert.equal(product.price_paise, 10_000);
  assert.deepEqual(await products("no-such-store"), []);
});

test("repeated and late events change nothing", async (t) => {
  t.after(() => deleteTestData(ids.store_id, ids.product_id));
  await applyStockEvents([event(1, 10), event(3, 8), event(2, 9)]); // Out of order in one batch.
  assert.equal((await products())[0].available, 8);
  await applyStockEvents([event(2, 9)]); // Late.
  await applyStockEvents([event(3, 8)]); // Repeated.
  assert.equal((await products())[0].available, 8);
  await applyStockEvents([event(4, 7)]);
  assert.equal((await products())[0].available, 7);
});

test("events are read again after a crash", async (t) => {
  t.after(() => Promise.all([redis.del(stream), deleteTestData(ids.store_id, ids.product_id)]));
  await send([event(1, 10), event(2, 9)]);
  const crash = async () => {
    throw new Error("crash before the ack");
  };
  await assert.rejects(consume(crash), /crash/);
  assert.deepEqual(await products(), []);

  await consume();
  assert.equal((await products())[0].available, 9);
  // Everything is acked now, so nothing comes back.
  assert.equal(await consumeBatch(redis, { stream, group: "catalog", handle: applyStockEvents }), 0);
});

test("after Redis loses its data, a replay brings back events we never read", async (t) => {
  t.after(() => Promise.all([redis.del(stream), deleteTestData(ids.store_id, ids.product_id)]));
  await send([event(1, 10)]);
  await consume();
  await send([event(2, 9)]);
  await redis.del(stream); // Stream and group are gone, and version 2 was never read.
  history = [event(1, 10), event(2, 9)];
  await consume();
  assert.equal((await products())[0].available, 9);
});

test("the catalog answers while every shared connection is busy", async (t) => {
  t.after(() => deleteTestData(ids.store_id, ids.product_id));
  await applyStockEvents([event(1, 10)]);
  // Like a rush of reserves: 20 slow queries, with more waiting behind them.
  const rush = Promise.all(Array.from({ length: 40 }, () => pool.query("SELECT pg_sleep(0.5)")));

  const start = performance.now();
  assert.equal((await products())[0].available, 10); // Not cached yet.
  await applyStockEvents([event(2, 9)]);
  assert.equal((await products())[0].available, 9); // The change shows at once.
  assert.ok(performance.now() - start < 400, "the catalog waited for the busy connections");
  await rush;
});
