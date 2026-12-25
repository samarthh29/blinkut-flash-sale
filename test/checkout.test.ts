import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { buildApp as buildCheckout } from "../src/checkout/app.ts";
import { createClients } from "../src/checkout/clients.ts";
import { buildApp as buildInventory } from "../src/inventory/app.ts";
import { pool } from "../src/shared/db.ts";
import { deleteTestData, newTestIds } from "./helpers.ts";

const inventory = buildInventory({ evalEnabled: true, logger: false });
let checkout: ReturnType<typeof buildCheckout>;
const { store_id, product_id } = newTestIds();
let buyer: string;
let stranger: string;

// Checkout calls inventory over real HTTP, so inventory needs a port here.
// There is no payment provider: payments have their own tests.
const NOWHERE = "http://127.0.0.1:1";
before(async () => {
  const inventoryUrl = await inventory.listen({ host: "127.0.0.1", port: 0 });
  checkout = buildCheckout({ clients: createClients(inventoryUrl, NOWHERE), logger: false });
});

beforeEach(async () => {
  const response = await inventory.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: 10, users: 2 },
  });
  [buyer, stranger] = response.json().users.map((user: { token: string }) => user.token);
});

after(async () => {
  await pool.query("DELETE FROM checkout.orders WHERE store_id = $1", [store_id]);
  await deleteTestData(store_id, product_id);
  await checkout.close();
  await inventory.close();
  await pool.end();
});

async function hold(qty = 1): Promise<string> {
  const response = await inventory.inject({
    method: "POST",
    url: "/api/cart/reserve",
    headers: { authorization: `Bearer ${buyer}` },
    body: { store_id, product_id, qty },
  });
  return response.json().reservation_id;
}

const buy = (reservation_id: string, key: string, token = buyer, app = checkout) =>
  app.inject({
    method: "POST",
    url: "/api/checkout",
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    body: { reservation_id },
  });

const getOrder = (id: string, token = buyer) =>
  checkout.inject({ url: `/api/orders/${id}`, headers: { authorization: `Bearer ${token}` } });

test("creates an order that only its buyer can read", async () => {
  const response = await buy(await hold(2), randomUUID());
  assert.equal(response.statusCode, 200);
  const order = response.json();
  assert.equal(order.status, "PENDING_PAYMENT");
  assert.equal(order.total_paise, 20_000); // 2 units at the default 10,000 paise.

  assert.deepEqual((await getOrder(order.id)).json(), order);
  assert.equal((await getOrder(order.id, stranger)).statusCode, 404);
  assert.equal((await getOrder(order.id, "bad")).statusCode, 401);
});

test("20 identical requests at once create one order", async () => {
  const id = await hold();
  const key = randomUUID();
  const replies = await Promise.all(Array.from({ length: 20 }, () => buy(id, key)));
  assert.deepEqual([...new Set(replies.map((reply) => reply.statusCode))], [200]);
  assert.equal(new Set(replies.map((reply) => reply.json().id)).size, 1);
});

test("one hold cannot become two orders, even with different keys", async () => {
  const id = await hold();
  const replies = await Promise.all(Array.from({ length: 20 }, () => buy(id, randomUUID())));
  assert.equal(replies.filter((reply) => reply.statusCode === 200).length, 1);
  assert.equal(replies.filter((reply) => reply.statusCode === 409).length, 19);
});

test("a repeat still returns the order after the hold has ended", async () => {
  const id = await hold();
  const key = randomUUID();
  const first = await buy(id, key);
  await pool.query("UPDATE inventory.reservations SET status = 'EXPIRED' WHERE id = $1", [id]);
  assert.deepEqual((await buy(id, key)).json(), first.json());
});

test("rejects a key reused for another hold", async () => {
  const key = randomUUID();
  await buy(await hold(), key);
  assert.equal((await buy(await hold(), key)).statusCode, 422);
});

test("rejects bad requests, and holds that are missing, ended or not yours", async () => {
  const id = await hold();
  assert.equal((await buy(id, randomUUID(), "bad")).statusCode, 401);
  assert.equal((await buy(id, "")).statusCode, 400);
  assert.equal((await buy("not-a-uuid", randomUUID())).statusCode, 400);
  assert.equal((await buy(randomUUID(), randomUUID())).statusCode, 404);
  assert.equal((await buy(id, randomUUID(), stranger)).statusCode, 404);

  await pool.query("UPDATE inventory.reservations SET status = 'EXPIRED' WHERE id = $1", [id]);
  assert.equal((await buy(id, randomUUID())).statusCode, 409);
});

test("returns 503 when inventory is down, and the same key works afterwards", async () => {
  const id = await hold();
  const key = randomUUID();
  const cutOff = buildCheckout({ clients: createClients(NOWHERE, NOWHERE), logger: false });
  assert.equal((await buy(id, key, buyer, cutOff)).statusCode, 503);
  await cutOff.close();
  assert.equal((await buy(id, key)).statusCode, 200);
});
