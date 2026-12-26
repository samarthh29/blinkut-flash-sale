import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { buildApp } from "../src/notification/app.ts";
import { notifyBuyers } from "../src/notification/notify.ts";
import { createToken } from "../src/shared/auth.ts";
import { consumeBatch } from "../src/shared/consumer.ts";
import { pool } from "../src/shared/db.ts";
import { sendToStream } from "../src/shared/outbox.ts";
import type { Event } from "../src/shared/outbox.ts";
import { connectRedis } from "../src/shared/redis.ts";

const app = buildApp({ logger: false });
const { log } = app;
const redis = connectRedis(console);
const stream = `test-stream-${randomUUID()}`;
let userId: string;
const users: string[] = [];

beforeEach(() => {
  userId = `test-user-${randomUUID()}`;
  users.push(userId);
});

after(async () => {
  await pool.query("DELETE FROM notification.notifications WHERE user_id = ANY($1)", [users]);
  await redis.del(stream);
  await redis.close();
  await app.close();
  await pool.end();
});

const event = (type: string, user_id = userId): Event => ({
  event_id: `test-${randomUUID()}`,
  type,
  occurred_at: new Date().toISOString(),
  data: { order_id: randomUUID(), user_id, product_id: "milk", qty: 2, total_paise: 10050 },
});

async function inbox(user = userId) {
  const response = await app.inject({
    url: "/api/notifications",
    headers: { authorization: `Bearer ${await createToken(user)}` },
  });
  assert.equal(response.statusCode, 200);
  return response.json().notifications;
}

test("a buyer gets one message, however often the event arrives", async () => {
  const confirmed = event("OrderConfirmed");
  await notifyBuyers([confirmed, confirmed], log); // Twice in one batch.
  await Promise.all([notifyBuyers([confirmed], log), notifyBuyers([confirmed], log)]); // And again later.

  const messages = await inbox();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].order_id, confirmed.data.order_id);
  assert.equal(messages[0].message, "Your order is confirmed: 2 x milk for Rs 100.50.");
});

test("a failure and a later refund are two messages, and unknown events are ignored", async () => {
  await notifyBuyers([event("OrderFailed"), event("SomethingNew")], log);
  await notifyBuyers([event("OrderRefunded")], log);
  const types = (await inbox()).map((message: { type: string }) => message.type);
  assert.deepEqual(types.sort(), ["OrderFailed", "OrderRefunded"]);
});

test("buyers see only their own messages, and need a token", async () => {
  await notifyBuyers([event("OrderConfirmed")], log);
  assert.deepEqual(await inbox(`test-user-${randomUUID()}`), []);
  assert.equal((await app.inject({ url: "/api/notifications" })).statusCode, 401);
});

test("a crash after saving but before the ack does not send a second message", async () => {
  await sendToStream(redis, stream)([event("OrderConfirmed")]);
  const consumer = { stream, group: "notification", handle: (events: Event[]) => notifyBuyers(events, log) };
  const crashing = {
    ...consumer,
    handle: async (events: Event[]) => {
      await notifyBuyers(events, log);
      throw new Error("crash before the ack");
    },
  };
  assert.equal(await consumeBatch(redis, crashing), 0); // Creates the group.
  await assert.rejects(consumeBatch(redis, crashing), /crash/);
  assert.equal(await consumeBatch(redis, consumer), 1); // The same event comes back.
  assert.equal((await inbox()).length, 1);
});
