import assert from "node:assert/strict";
import { after, test } from "node:test";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/inventory/db.ts";
import { deleteTestData, newTestIds, readStock } from "./helpers.ts";

const STOCK = 100;
const BUYERS = 500;

const app = buildApp({ evalEnabled: true, logger: false });
const { store_id, product_id } = newTestIds();

after(async () => {
  await deleteTestData(store_id, product_id);
  await app.close();
  await pool.end();
});

test("500 buyers reserve 1 unit each at once, and exactly 100 succeed", async () => {
  const setup = await app.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: STOCK, users: BUYERS },
  });
  const users: { id: string; token: string }[] = setup.json().users;
  assert.equal(users.length, BUYERS);

  // map() starts all 500 requests without waiting. Promise.all then waits for every reply.
  // inject() skips the network: Windows refuses some of 500 connections opened at once.
  const replies = await Promise.all(
    users.map(({ token }) =>
      app.inject({
        method: "POST",
        url: "/api/cart/reserve",
        headers: { authorization: `Bearer ${token}` },
        body: { store_id, product_id, qty: 1 },
      }),
    ),
  );

  // What the buyers were told.
  const winners = replies.filter((reply) => reply.statusCode === 200);
  const soldOut = replies.filter((reply) => reply.statusCode === 409);
  assert.equal(winners.length, STOCK);
  assert.equal(soldOut.length, BUYERS - STOCK);

  // What the database says. It must tell the same story.
  assert.deepEqual(await readStock(store_id, product_id), {
    total: STOCK, available: 0, reserved: STOCK, sold: 0,
  });
  const saved = await pool.query<{ id: string }>(
    "SELECT id FROM inventory.reservations WHERE store_id = $1 AND product_id = $2",
    [store_id, product_id],
  );
  const savedIds = saved.rows.map((row) => row.id).sort();
  const winnerIds = winners.map((reply) => reply.json().reservation_id).sort();
  assert.deepEqual(savedIds, winnerIds);
});
