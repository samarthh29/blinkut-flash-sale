import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/inventory/db.ts";
import { deleteTestData, newTestIds, readStock } from "./helpers.ts";

const STOCK = 50;
const app = buildApp({ evalEnabled: true, logger: false });
const { store_id, product_id } = newTestIds();
let token: string;

beforeEach(async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: STOCK, users: 1 },
  });
  token = response.json().users[0].token;
});

after(async () => {
  await deleteTestData(store_id, product_id);
  await app.close();
  await pool.end();
});

async function hold(qty: number): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/cart/reserve",
    headers: { authorization: `Bearer ${token}` },
    body: { store_id, product_id, qty },
  });
  return response.json().reservation_id;
}

const settle = (action: string, id: string, serviceToken = process.env.SERVICE_TOKEN!) =>
  app.inject({
    method: "POST",
    url: `/internal/reservations/${id}/${action}`,
    headers: { "x-service-token": serviceToken },
  });

test("confirm moves the units to sold, once, even when repeated", async () => {
  const id = await hold(2);
  assert.equal((await settle("confirm", id)).statusCode, 200);
  assert.equal((await settle("confirm", id)).statusCode, 200);
  assert.deepEqual(await readStock(store_id, product_id), {
    total: STOCK, available: 48, reserved: 0, sold: 2,
  });
});

test("release gives the units back, once, even when repeated", async () => {
  const id = await hold(2);
  await hold(3); // Someone else's hold must not be touched.
  assert.equal((await settle("release", id)).statusCode, 200);
  assert.equal((await settle("release", id)).statusCode, 200);
  assert.deepEqual(await readStock(store_id, product_id), {
    total: STOCK, available: 47, reserved: 3, sold: 0,
  });
});

test("a hold that ended one way cannot end the other way", async () => {
  const sold = await hold(1);
  await settle("confirm", sold);
  assert.equal((await settle("release", sold)).statusCode, 409);

  const released = await hold(1);
  await settle("release", released);
  assert.equal((await settle("confirm", released)).statusCode, 409);

  assert.deepEqual(await readStock(store_id, product_id), {
    total: STOCK, available: 49, reserved: 0, sold: 1,
  });
});

test("when confirm and release race, exactly one wins for each hold", async () => {
  const ids = await Promise.all(Array.from({ length: STOCK }, () => hold(1)));
  const results = await Promise.all(
    ids.map(async (id, i) => {
      // Alternate which call starts first, so both sides get a chance to win.
      const order = i % 2 ? ["confirm", "release"] : ["release", "confirm"];
      const [first, second] = await Promise.all(order.map((action) => settle(action, id)));
      assert.deepEqual([first!.statusCode, second!.statusCode].sort(), [200, 409]);
      return first!.statusCode === 200 ? order[0] : order[1];
    }),
  );

  const sold = results.filter((winner) => winner === "confirm").length;
  assert.deepEqual(await readStock(store_id, product_id), {
    total: STOCK, available: STOCK - sold, reserved: 0, sold,
  });
});

test("rejects callers without the service token, and unknown or malformed IDs", async () => {
  const id = await hold(1);
  assert.equal((await settle("confirm", id, "")).statusCode, 401);
  assert.equal((await settle("confirm", id, "wrong")).statusCode, 401);
  assert.equal((await settle("confirm", randomUUID())).statusCode, 404);
  assert.equal((await settle("confirm", "not-a-uuid")).statusCode, 400);
  assert.equal((await readStock(store_id, product_id)).reserved, 1);
});
