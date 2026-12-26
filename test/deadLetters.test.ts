import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { notifyBuyers } from "../src/notification/notify.ts";
import { buildApp } from "../src/ops/app.ts";
import { consumeBatch } from "../src/shared/consumer.ts";
import { pool } from "../src/shared/db.ts";
import { connectRedis } from "../src/shared/redis.ts";

const redis = connectRedis(console);
const app = buildApp({ logger: false, admin: { token: "test-admin", redis } });
const user_id = `test-user-${randomUUID()}`;
const streams: string[] = [];
let stream: string;

const consumer = () => ({
  stream,
  group: "notification",
  handle: (events: Parameters<typeof notifyBuyers>[0]) => notifyBuyers(events, app.log),
});
const add = (event: string) => redis.xAdd(stream, "*", { event });
const order = (order_id: string = randomUUID()) =>
  JSON.stringify({
    event_id: `test-${randomUUID()}`, type: "OrderFailed", occurred_at: new Date().toISOString(),
    data: { order_id, user_id },
  });
const messages = async () =>
  (await pool.query("SELECT 1 FROM notification.notifications WHERE user_id = $1", [user_id])).rowCount;
const setAside = async () =>
  (await pool.query("SELECT event, error, replayed_at FROM ops.dead_letters WHERE stream = $1 ORDER BY id", [stream])).rows;
const failTimes = async (times: number) => {
  for (let i = 0; i < times; i++) await assert.rejects(consumeBatch(redis, consumer()));
};
const admin = (method: "GET" | "POST", path = "", token = "test-admin") =>
  app.inject({ method, url: `/api/ops/dead-letters${path}`, headers: { "x-admin-token": token } });

before(async () => {
  while (!redis.isReady) await new Promise((resolve) => setTimeout(resolve, 20));
});
beforeEach(async () => {
  await pool.query("DELETE FROM notification.notifications WHERE user_id = $1", [user_id]);
  stream = `test-stream-${randomUUID()}`;
  streams.push(stream);
  await consumeBatch(redis, consumer()); // Creates the group.
});
after(async () => {
  await pool.query("DELETE FROM notification.notifications WHERE user_id = $1", [user_id]);
  await pool.query("DELETE FROM ops.dead_letters WHERE stream = ANY($1)", [streams]);
  await redis.del(streams);
  await redis.close();
  await app.close();
  await pool.end();
});

test("broken events are set aside after 5 tries, and the good ones go through", async () => {
  await add(order());
  await add(order("not-a-uuid")); // The database refuses this one, every time.
  await add("{ not json");
  await add(order());

  await failTimes(4);
  assert.equal(await messages(), 0);
  assert.equal((await setAside()).length, 0);

  assert.equal(await consumeBatch(redis, consumer()), 4);
  assert.equal(await messages(), 2);
  const dead = await setAside();
  assert.equal(dead.length, 2);
  assert.match(dead[0].error, /uuid/);
  assert.equal(dead[1].event, "{ not json");
  // Nothing is left, and the next event is handled at once.
  assert.equal((await redis.xPending(stream, "notification")).pending, 0);
  await add(order());
  assert.equal(await consumeBatch(redis, consumer()), 1);
  assert.equal(await messages(), 3);
});

test("a short problem sets nothing aside", async () => {
  await add(order());
  const broken = { ...consumer(), handle: async () => { throw new Error("down for a moment"); } };
  for (let i = 0; i < 3; i++) await assert.rejects(consumeBatch(redis, broken), /down for a moment/);
  assert.equal(await consumeBatch(redis, consumer()), 1);
  assert.equal(await messages(), 1);
  assert.equal((await setAside()).length, 0);
});

test("a long database outage sets nothing aside either", async (t) => {
  await add(order());
  const outage = t.mock.method(pool, "query", async () => {
    throw new Error("connection refused");
  });
  for (let i = 0; i < 8; i++) await assert.rejects(consumeBatch(redis, consumer()), /connection refused/);
  outage.mock.restore();
  assert.equal(await consumeBatch(redis, consumer()), 1);
  assert.equal(await messages(), 1);
  assert.equal((await setAside()).length, 0);
});

test("after a fix, the replay sends them again, once", async () => {
  await add(order("not-a-uuid"));
  await failTimes(4);
  await consumeBatch(redis, consumer());

  const { dead_letters } = (await admin("GET")).json();
  const mine = dead_letters.filter((letter: { stream: string }) => letter.stream === stream);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].consumer_group, "notification");

  assert.ok((await admin("POST", "/replay")).json().replayed >= 1);
  assert.ok((await setAside())[0].replayed_at);
  await admin("POST", "/replay"); // Nothing left to send for this one.

  // "Fixed": a handler that understands the event now.
  const fixed: unknown[] = [];
  await consumeBatch(redis, { ...consumer(), handle: async (events) => fixed.push(...events) });
  assert.equal(fixed.length, 1);
});

test("only the owner can see or replay them", async () => {
  assert.equal((await admin("GET", "", "wrong")).statusCode, 401);
  assert.equal((await admin("POST", "/replay", "wrong")).statusCode, 401);
  const plain = buildApp({ logger: false });
  assert.equal((await plain.inject("/api/ops/dead-letters")).statusCode, 404);
  await plain.close();
});
