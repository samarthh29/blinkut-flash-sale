import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildApp as buildCatalog } from "../src/catalog/app.ts";
import { applyStockEvents } from "../src/catalog/applyEvents.ts";
import { WaitingRoom } from "../src/catalog/waitingRoom.ts";
import { buildApp as buildInventory } from "../src/inventory/app.ts";
import { pool } from "../src/shared/db.ts";
import { createPass } from "../src/shared/pass.ts";
import { connectRedis } from "../src/shared/redis.ts";
import { deleteTestData, newTestIds, readStock } from "./helpers.ts";

const PER_SECOND = 5;
const redis = connectRedis(console);
const room = new WaitingRoom(redis, PER_SECOND);
const inventory = buildInventory({ evalEnabled: true, logger: false });
const catalog = buildCatalog({ replay: async () => 0, room, logger: false });
const all: { store_id: string; product_id: string }[] = [];

before(async () => {
  while (!redis.isReady) await sleep(10);
});

after(async () => {
  for (const ids of all) {
    await deleteTestData(ids.store_id, ids.product_id);
    const line = `waiting-room:${JSON.stringify([ids.store_id, ids.product_id])}`;
    await redis.del([line, `${line}:numbers`]);
  }
  await redis.close();
  await catalog.close();
  await inventory.close();
  await pool.end();
});

type User = { id: string; token: string };

async function setup(options: { flash?: boolean; stock?: number; users: number }) {
  const ids = newTestIds();
  all.push(ids);
  const response = await inventory.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { ...ids, stock: 100, ...options },
  });
  // Hands the event straight to the catalog. Other tests cover the way through Redis.
  const { rows } = await pool.query(
    "SELECT type, data, created_at AS occurred_at FROM inventory.outbox WHERE data->>'store_id' = $1",
    [ids.store_id],
  );
  await applyStockEvents(rows);
  return { ids, users: response.json().users as User[] };
}

const visit = async (user: User, body: object) =>
  catalog.inject({
    method: "POST", url: "/api/waiting-room", body,
    headers: { authorization: `Bearer ${user.token}` },
  });

const reserve = (user: User, ids: object, pass?: string) =>
  inventory.inject({
    method: "POST", url: "/api/cart/reserve", body: { ...ids, qty: 1 },
    headers: { authorization: `Bearer ${user.token}`, ...(pass && { "x-waiting-room-pass": pass }) },
  });

test("people enter in order, at a fixed speed, and asking again keeps your place", async () => {
  const { ids } = await setup({ flash: true, users: 1 });
  const place = (i: number) => room.visit(`user-${i}`, ids.store_id, ids.product_id);

  // The first second's worth of people go straight in, the rest get a place in line.
  const places = [];
  for (let i = 1; i <= 20; i++) places.push(await place(i));
  assert.deepEqual(places.slice(0, 5), [0, 0, 0, 0, 0]);
  assert.ok(places[19]! >= 13 && places[19]! <= 15, `last place was ${places[19]}`);

  const first = await place(20);
  assert.ok((await place(20)) <= first);
  await sleep(1000);
  const moved = first - (await place(20));
  assert.ok(moved >= 4 && moved <= 7, `the line moved ${moved} places in a second`);
});

test("a quiet time does not save up places for a rush", async () => {
  const { ids } = await setup({ flash: true, users: 1 });
  await room.visit("early", ids.store_id, ids.product_id);
  await sleep(2500); // Enough for 12 more people, if places were saved up.
  const places = await Promise.all(
    Array.from({ length: 30 }, (_, i) => room.visit(`rush-${i}`, ids.store_id, ids.product_id)),
  );
  const ready = places.filter((place) => place === 0).length;
  assert.ok(ready >= 5 && ready <= 6, `${ready} people got in at once`);
  // Everyone waiting has a different place, give or take the line moving meanwhile.
  assert.ok(new Set(places.filter((place) => place > 0)).size >= 23);
});

test("a flash product needs your own, valid pass", async () => {
  const { ids, users } = await setup({ flash: true, users: 2 });
  const [buyer, other] = users as [User, User];
  assert.equal((await reserve(buyer, ids)).statusCode, 403);

  const ready = (await visit(buyer, ids)).json();
  assert.equal(ready.status, "ready");
  const wrongStore = await createPass({ userId: buyer.id, storeId: "x", productId: ids.product_id });
  for (const pass of [wrongStore, buyer.token, "nonsense"]) {
    assert.equal((await reserve(buyer, ids, pass)).statusCode, 403);
  }
  assert.equal((await reserve(other, ids, ready.pass)).statusCode, 403); // Not yours to use.
  assert.equal((await reserve({ id: "", token: ready.pass }, ids)).statusCode, 401); // Not a login.
  assert.equal((await readStock(ids.store_id, ids.product_id)).reserved, 0);

  assert.equal((await reserve(buyer, ids, ready.pass)).statusCode, 200);
});

test("normal products need no pass, and get no line", async () => {
  const { ids, users } = await setup({ users: 1 });
  assert.equal((await reserve(users[0]!, ids)).statusCode, 200);
  assert.deepEqual((await visit(users[0]!, ids)).json(), { status: "ready" });
});

test("people in line hear their place, and when it is sold out", async () => {
  const { ids, users } = await setup({ flash: true, users: 12 });
  let last;
  for (const user of users) last = (await visit(user, ids)).json();
  assert.equal(last.status, "waiting");
  assert.ok(last.position >= 5 && last.retry_after >= 1);

  const soldOut = await setup({ flash: true, stock: 0, users: 1 });
  const answer = await visit(soldOut.users[0]!, soldOut.ids);
  assert.deepEqual(answer.json(), { status: "sold_out" });
  assert.equal((await visit(users[0]!, { store_id: "no", product_id: "no" })).statusCode, 404);
});

test("without Redis everyone gets in", async (t) => {
  const { ids, users } = await setup({ flash: true, users: 1 });
  const offline = connectRedis({ error: () => {} });
  offline.destroy();
  const app = buildCatalog({ replay: async () => 0, room: new WaitingRoom(offline), logger: false });
  t.after(() => app.close());
  const response = await app.inject({
    method: "POST", url: "/api/waiting-room", body: ids,
    headers: { authorization: `Bearer ${users[0]!.token}` },
  });
  assert.equal((await reserve(users[0]!, ids, response.json().pass)).statusCode, 200);
});
