import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { buildApp } from "../src/inventory/app.ts";
import { replayEvents } from "../src/shared/replay.ts";
import { inTransaction, pool } from "../src/shared/db.ts";
import { publishBatch, sendToStream } from "../src/shared/outbox.ts";
import type { Event } from "../src/shared/outbox.ts";
import { connectRedis } from "../src/shared/redis.ts";
import { deleteTestData, newTestIds } from "./helpers.ts";

const app = buildApp({ evalEnabled: true, logger: false });
const redis = connectRedis(console);
const stream = `test-stream-${randomUUID()}`;
const { store_id, product_id } = newTestIds();
let token: string;

beforeEach(async () => {
  await pool.query("DELETE FROM inventory.outbox WHERE data->>'store_id' = $1", [store_id]);
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: 20, users: 1 },
  });
  token = response.json().users[0].token;
});

after(async () => {
  await deleteTestData(store_id, product_id);
  await redis.del(stream);
  await redis.close();
  await app.close();
  await pool.end();
});

const reserve = (qty: number) =>
  app.inject({
    method: "POST",
    url: "/api/cart/reserve",
    headers: { authorization: `Bearer ${token}` },
    body: { store_id, product_id, qty },
  });

// Other test files write events at the same time, so only look at ours.
const ours = (events: Event[]) => events.filter((event) => event.data.store_id === store_id);

const saved = async () =>
  (
    await pool.query(
      `SELECT data, published_at FROM inventory.outbox WHERE data->>'store_id' = $1 ORDER BY id`,
      [store_id],
    )
  ).rows;

async function publishAll(send: (events: Event[]) => Promise<unknown>) {
  while ((await publishBatch("inventory", send)) > 0);
}

test("every stock change saves one event with the new numbers", async () => {
  const id = (await reserve(3)).json().reservation_id;
  await app.inject({
    method: "POST",
    url: `/internal/reservations/${id}/confirm`,
    headers: { "x-service-token": process.env.SERVICE_TOKEN! },
  });

  const numbers = (await saved()).map(({ data }) => [data.available, data.reserved, data.sold]);
  assert.deepEqual(numbers, [
    [20, 0, 0],
    [17, 3, 0],
    [17, 0, 3],
  ]);
});

test("no change means no event: sold out, or a transaction that fails", async () => {
  assert.equal((await reserve(21)).statusCode, 409);
  const failing = inTransaction(async (db) => {
    await db.query("UPDATE inventory.stock SET available = 19, sold = 1 WHERE store_id = $1", [
      store_id,
    ]);
    throw new Error("crash");
  });
  await assert.rejects(failing, /crash/);
  assert.equal((await saved()).length, 1); // Only the one from eval/setup.
});

test("concurrent changes arrive in the stream once each and in order", async () => {
  await Promise.all(Array.from({ length: 30 }, () => reserve(1)));
  // Two publishers at once must not mix up the order.
  const send = sendToStream(redis, stream);
  await Promise.all([publishAll(send), publishAll(send)]);
  await publishAll(send);

  const entries = await redis.xRange(stream, "-", "+");
  const events = ours((entries ?? []).map((entry) => JSON.parse(entry.message.event!)));
  assert.equal(events.length, 21); // The setup, then 20 successful reserves.
  assert.deepEqual(events.map((event) => event.data.available), Array.from({ length: 21 }, (_, i) => 20 - i));
  assert.equal(new Set(events.map((event) => event.event_id)).size, 21);

  const versions = events.map((event) => Number(event.data.version));
  assert.deepEqual(versions, versions.map((_, i) => versions[0]! + i));
});

test("a crash after sending repeats events but never loses them", async () => {
  await reserve(1);
  const received: Event[] = [];
  const crash = async (events: Event[]) => {
    received.push(...events);
    throw new Error("crash before marking as sent");
  };
  await assert.rejects(publishBatch("inventory", crash), /crash/);
  assert.ok((await saved()).every((row) => row.published_at === null));

  const sentBefore = ours(received).map((event) => event.event_id);
  received.length = 0;
  await publishAll(async (events) => received.push(...events));
  const sentAgain = ours(received).map((event) => event.event_id);
  assert.equal(sentAgain.length, 2);
  assert.ok(sentBefore.every((id) => sentAgain.includes(id)));
  assert.ok((await saved()).every((row) => row.published_at !== null));
});

test("a replay sends every event again, with the same IDs and order", async () => {
  await reserve(1);
  await reserve(2);
  const received: Event[] = [];
  const collect = async (events: Event[]) => received.push(...events);
  await publishAll(collect);
  const first = ours(received);
  received.length = 0;

  await replayEvents("inventory");
  await reserve(3); // Someone buys during the replay.
  await publishAll(collect);
  const again = ours(received);
  assert.equal(first.length, 3);
  assert.equal(again.length, 4);
  assert.equal(again[0]!.data.available, 14); // The new event did not have to wait.
  assert.deepEqual(again.slice(1), first);
});

test("only our own services can start a replay", async () => {
  const response = await app.inject({ method: "POST", url: "/internal/events/replay" });
  assert.equal(response.statusCode, 401);
});
