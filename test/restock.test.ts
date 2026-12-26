import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/shared/db.ts";
import { deleteTestData } from "./helpers.ts";

const app = buildApp({ evalEnabled: true, logger: false });
const run = randomUUID();
const store_id = `test-store-${run}`;
const products: string[] = [];

after(async () => {
  await deleteTestData(store_id, `keep-${run}`); // The products go next.
  await pool.query("DELETE FROM inventory.products WHERE id = ANY($1)", [products]);
  await app.close();
  await pool.end();
});

// Sets up a product and reserves units, as if that happened some minutes ago.
async function sell(name: string, stock: number, holds: { qty: number; minutesAgo: number }[]) {
  const product_id = `test-${name}-${run}`;
  products.push(product_id);
  const setup = await app.inject({
    method: "POST", url: "/api/eval/setup", body: { store_id, product_id, stock, users: 1 },
  });
  const authorization = `Bearer ${setup.json().users[0].token}`;
  const ids: string[] = [];
  for (const { qty, minutesAgo } of holds) {
    const reply = await app.inject({
      method: "POST", url: "/api/cart/reserve", headers: { authorization }, body: { store_id, product_id, qty },
    });
    assert.equal(reply.statusCode, 200);
    ids.push(reply.json().reservation_id);
    await pool.query(
      "UPDATE inventory.reservations SET created_at = now() - make_interval(mins => $2) WHERE id = $1",
      [reply.json().reservation_id, minutesAgo],
    );
  }
  return { product_id, ids };
}
const ask = (query = "") => app.inject(`/api/restock-suggestions?store_id=${store_id}${query}`);
const suggestion = async (product_id: string, query = "") =>
  (await ask(query)).json().suggestions.find((s: { product_id: string }) => s.product_id === product_id);

test("suggests what is missing for the next 30 minutes", async () => {
  // 60 units in 30 minutes is 2 per minute. 30 more minutes need 60, and 40 are left.
  const { product_id } = await sell("milk", 100, [{ qty: 30, minutesAgo: 30 }, { qty: 30, minutesAgo: 5 }]);
  const milk = await suggestion(product_id);
  assert.deepEqual(
    [milk.available, milk.units_taken, milk.units_per_minute, milk.minutes_left],
    [40, 60, 2, 20],
  );
  assert.equal(milk.suggested_units, 20);
  assert.equal(await suggestion(product_id, "&cover_minutes=15"), undefined); // 40 is enough for that.
});

test("after selling out, the quiet time does not count as low demand", async () => {
  // 40 units in 20 minutes, then nothing left for 30 minutes.
  const { product_id } = await sell("bread", 40, [{ qty: 20, minutesAgo: 50 }, { qty: 20, minutesAgo: 30 }]);
  const bread = await suggestion(product_id);
  assert.deepEqual([bread.units_per_minute, bread.minutes_left, bread.suggested_units], [2, 0, 60]);
  assert.equal((await ask()).json().suggestions[0].product_id, product_id); // The most urgent first.
});

test("a short rush counts as 10 minutes", async () => {
  const { product_id } = await sell("eggs", 100, [{ qty: 100, minutesAgo: 0 }]);
  assert.equal((await suggestion(product_id)).suggested_units, 300);
});

test("old sales, slow sales and units that came back need no restock", async () => {
  const old = await sell("old", 100, [{ qty: 90, minutesAgo: 90 }]);
  const slow = await sell("slow", 100, [{ qty: 1, minutesAgo: 20 }]);
  const back = await sell("back", 100, [{ qty: 90, minutesAgo: 20 }]);
  const release = await app.inject({
    method: "POST", url: `/internal/reservations/${back.ids[0]}/release`,
    headers: { "x-service-token": process.env.SERVICE_TOKEN },
  });
  assert.equal(release.statusCode, 200);
  for (const { product_id } of [old, slow, back]) assert.equal(await suggestion(product_id), undefined);
  assert.ok(await suggestion(old.product_id, "&window_minutes=120&cover_minutes=60"));
});

test("refuses unclear questions", async () => {
  assert.equal((await app.inject("/api/restock-suggestions")).statusCode, 400);
  assert.equal((await ask("&cover_minutes=0")).statusCode, 400);
  assert.equal((await app.inject("/api/restock-suggestions?store_id=no-such-store")).statusCode, 404);
});
