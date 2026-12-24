import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/inventory/db.ts";
import { deleteTestData, newTestIds, readStock } from "./helpers.ts";

const app = buildApp({ evalEnabled: true, logger: false });
const { store_id, product_id } = newTestIds();
let user: { id: string; token: string };

// Every test starts with 5 units and a new user.
beforeEach(async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: 5, users: 1 },
  });
  user = response.json().users[0];
});

after(async () => {
  await deleteTestData(store_id, product_id);
  await app.close();
  await pool.end();
});

const reserve = (qty: number, token = user.token) =>
  app.inject({
    method: "POST",
    url: "/api/cart/reserve",
    headers: { authorization: `Bearer ${token}` },
    body: { store_id, product_id, qty },
  });

test("holds the units and saves a reservation for the user", async () => {
  const response = await reserve(2);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(await readStock(store_id, product_id), {
    total: 5, available: 3, reserved: 2, sold: 0,
  });

  const saved = await pool.query(
    `SELECT user_id, qty, status, expires_at > now() AS active
     FROM inventory.reservations WHERE id = $1`,
    [response.json().reservation_id],
  );
  assert.deepEqual(saved.rows, [{ user_id: user.id, qty: 2, status: "HELD", active: true }]);
});

test("returns 409 and takes nothing when there is not enough stock", async () => {
  assert.equal((await reserve(6)).statusCode, 409);
  assert.equal((await reserve(5)).statusCode, 200);
  assert.equal((await reserve(1)).statusCode, 409);
  assert.deepEqual(await readStock(store_id, product_id), {
    total: 5, available: 0, reserved: 5, sold: 0,
  });
});

test("returns 401 without a valid token", async () => {
  const [header, , signature] = user.token.split(".");
  const otherUser = Buffer.from(JSON.stringify({ sub: "someone-else" })).toString("base64url");

  assert.equal((await reserve(1, "")).statusCode, 401);
  assert.equal((await reserve(1, `${header}.${otherUser}.${signature}`)).statusCode, 401);
  assert.equal((await readStock(store_id, product_id)).available, 5);
});

test("returns 400 for a quantity below 1", async () => {
  assert.equal((await reserve(0)).statusCode, 400);
  assert.equal((await reserve(-3)).statusCode, 400);
});
