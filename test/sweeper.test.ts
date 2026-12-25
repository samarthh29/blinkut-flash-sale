import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/inventory/db.ts";
import { sweepExpired } from "../src/inventory/sweeper.ts";
import { deleteTestData, newTestIds, readStock } from "./helpers.ts";

const app = buildApp({ evalEnabled: true, logger: false });
const { store_id, product_id } = newTestIds();
let token: string;

beforeEach(async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: 50, users: 1 },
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

const settle = (action: string, id: string) =>
  app.inject({
    method: "POST",
    url: `/internal/reservations/${id}/${action}`,
    headers: { "x-service-token": process.env.SERVICE_TOKEN! },
  });

// Moves the expiry into the past, so tests do not have to wait 5 minutes.
const makeExpired = (ids: string[]) =>
  pool.query(
    "UPDATE inventory.reservations SET expires_at = now() - interval '1 second' WHERE id = ANY($1)",
    [ids],
  );

test("expired holds go back to stock, and active holds stay", async () => {
  await makeExpired([await hold(2), await hold(3)]);
  await hold(4);
  await sweepExpired();
  await sweepExpired(); // Sweeping again must not give the units back twice.
  assert.deepEqual(await readStock(store_id, product_id), {
    total: 50, available: 46, reserved: 4, sold: 0,
  });
});

test("a sold hold never expires, and an expired hold cannot be sold", async () => {
  const sold = await hold(1);
  await settle("confirm", sold);
  const late = await hold(1);
  await makeExpired([sold, late]);
  await sweepExpired();

  assert.equal((await settle("confirm", late)).statusCode, 409);
  assert.equal((await settle("release", late)).statusCode, 200); // Already given back.
  assert.deepEqual(await readStock(store_id, product_id), {
    total: 50, available: 49, reserved: 0, sold: 1,
  });
});

test("when sweeps and confirms race, each unit ends up in exactly one place", async () => {
  const ids = await Promise.all(Array.from({ length: 50 }, () => hold(1)));
  await makeExpired(ids);

  const confirms = ids.map((id) => settle("confirm", id));
  const sweeps = Array.from({ length: 3 }, () => sweepExpired());
  const statuses = (await Promise.all(confirms)).map((response) => response.statusCode);
  await Promise.all(sweeps);
  await sweepExpired(); // Picks up anything the racing sweeps skipped.

  const sold = statuses.filter((status) => status === 200).length;
  assert.equal(statuses.filter((status) => status === 409).length, 50 - sold);
  assert.deepEqual(await readStock(store_id, product_id), {
    total: 50, available: 50 - sold, reserved: 0, sold,
  });
});
