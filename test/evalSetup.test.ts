import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { decodeJwt } from "jose";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/inventory/db.ts";

const app = buildApp({ evalEnabled: true, logger: false });
const store_id = `test-store-${randomUUID()}`;
const product_id = `test-product-${randomUUID()}`;

const setup = (body: object) => app.inject({ method: "POST", url: "/api/eval/setup", body });

async function readStock() {
  const result = await pool.query(
    `SELECT total, available, reserved, sold FROM inventory.stock
     WHERE store_id = $1 AND product_id = $2`,
    [store_id, product_id],
  );
  return result.rows[0];
}

after(async () => {
  await pool.query("DELETE FROM inventory.reservations WHERE store_id = $1", [store_id]);
  await pool.query("DELETE FROM inventory.stock WHERE store_id = $1", [store_id]);
  await pool.query("DELETE FROM inventory.stores WHERE id = $1", [store_id]);
  await pool.query("DELETE FROM inventory.products WHERE id = $1", [product_id]);
  await app.close();
  await pool.end();
});

test("seeds stock and returns a token for each user", async () => {
  const response = await setup({ store_id, product_id, stock: 100, users: 3 });
  assert.equal(response.statusCode, 200);

  const { users } = response.json<{ users: { id: string; token: string }[] }>();
  assert.equal(new Set(users.map((user) => user.id)).size, 3);
  for (const user of users) assert.equal(decodeJwt(user.token).sub, user.id);

  assert.deepEqual(await readStock(), { total: 100, available: 100, reserved: 0, sold: 0 });
});

test("calling it again resets the stock and removes old reservations", async () => {
  await pool.query(
    `INSERT INTO inventory.reservations (user_id, store_id, product_id, qty, expires_at)
     VALUES ('someone', $1, $2, 1, now())`,
    [store_id, product_id],
  );
  await pool.query(
    "UPDATE inventory.stock SET available = 99, reserved = 1 WHERE store_id = $1",
    [store_id],
  );

  const response = await setup({ store_id, product_id, stock: 5, users: 1 });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(await readStock(), { total: 5, available: 5, reserved: 0, sold: 0 });

  const left = await pool.query("SELECT 1 FROM inventory.reservations WHERE store_id = $1", [store_id]);
  assert.equal(left.rowCount, 0);
});

test("rejects bad input with 400", async () => {
  assert.equal((await setup({ store_id, product_id, stock: -1, users: 1 })).statusCode, 400);
  assert.equal((await setup({ product_id, stock: 1, users: 1 })).statusCode, 400);
});

test("does not exist when the flag is off", async () => {
  const offApp = buildApp({ evalEnabled: false, logger: false });
  const response = await offApp.inject({ method: "POST", url: "/api/eval/setup", body: {} });
  assert.equal(response.statusCode, 404);
  await offApp.close();
});
