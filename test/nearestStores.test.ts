import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { buildApp } from "../src/inventory/app.ts";
import { pool } from "../src/shared/db.ts";
import { deleteTestData } from "./helpers.ts";

const app = buildApp({ evalEnabled: true, logger: false });
const run = randomUUID();
const product_id = `test-product-${run}`;
const id = (name: string) => `test-store-${name}-${run}`;

// Real places in Bengaluru, and one in another city.
const PLACES = {
  mgroad: { lat: 12.9756, lng: 77.6068, stock: 1 },
  indiranagar: { lat: 12.9784, lng: 77.6408, stock: 2 },
  koramangala: { lat: 12.9352, lng: 77.6245, stock: 50 },
  jayanagar: { lat: 12.925, lng: 77.5938, stock: 50 },
  hebbal: { lat: 13.0358, lng: 77.597, stock: 50 },
  mumbai: { lat: 19.076, lng: 72.8777, stock: 50 },
};
let token: string;

const setup = (body: object) => app.inject({ method: "POST", url: "/api/eval/setup", body });

before(async () => {
  for (const [name, { stock, lat, lng }] of Object.entries(PLACES)) {
    const reply = await setup({ store_id: id(name), product_id, stock, users: 1, lat, lng });
    token = reply.json().users[0].token;
  }
});

after(async () => {
  for (const name of Object.keys(PLACES)) {
    await deleteTestData(id(name), `keep-${run}`); // The product goes last, all stores use it.
  }
  await pool.query("DELETE FROM inventory.products WHERE id = $1", [product_id]);
  await app.close();
  await pool.end();
});

const search = (query: string, product = product_id) =>
  app.inject(`/api/products/${product}/nearest-stores?${query}`);
const names = (reply: Awaited<ReturnType<typeof search>>) =>
  reply.json().stores.map((store: { store_id: string }) => store.store_id);
const reserve = (name: string) =>
  app.inject({
    method: "POST", url: "/api/cart/reserve",
    headers: { authorization: `Bearer ${token}` },
    body: { store_id: id(name), product_id, qty: 1 },
  });

test("a sold out store still answers 409, and the search finds the nearest others", async () => {
  // While it has stock, the store itself is the nearest.
  assert.equal(names(await search(`store_id=${id("mgroad")}`))[0], id("mgroad"));

  assert.equal((await reserve("mgroad")).statusCode, 200);
  assert.equal((await reserve("mgroad")).statusCode, 409);

  const found = await search(`store_id=${id("mgroad")}`);
  // Three at most, so Hebbal at 6.8 km is left out.
  assert.deepEqual(names(found), [id("indiranagar"), id("koramangala"), id("jayanagar")]);
  const [first] = found.json().stores;
  assert.equal(first.available, 2);
  assert.ok(Math.abs(first.distance_km - 3.7) < 0.1, `got ${first.distance_km} km`);

  assert.equal((await reserve("indiranagar")).statusCode, 200);
});

test("only offers stores with enough units, and not too far away", async () => {
  const many = names(await search(`store_id=${id("mgroad")}&qty=10`));
  assert.deepEqual(many, [id("koramangala"), id("jayanagar"), id("hebbal")]);
  assert.deepEqual(names(await search(`store_id=${id("mgroad")}&qty=10&max_km=5`)), [id("koramangala")]);
  assert.deepEqual(names(await search(`store_id=${id("mgroad")}&qty=1000`)), []);
});

test("also works from where the buyer is", async () => {
  assert.deepEqual(names(await search("lat=19.07&lng=72.87")), [id("mumbai")]);
});

test("setup without a location keeps the one a store has", async () => {
  await setup({ store_id: id("mumbai"), product_id, stock: 50, users: 1 });
  assert.deepEqual(names(await search("lat=19.07&lng=72.87")), [id("mumbai")]);
});

test("refuses unclear questions", async () => {
  assert.equal((await search("")).statusCode, 400);
  assert.equal((await search("lat=12.9")).statusCode, 400);
  assert.equal((await search("lat=99&lng=77")).statusCode, 400);
  assert.equal((await search(`store_id=${id("mgroad")}&qty=0`)).statusCode, 400);
  assert.equal((await search("store_id=no-such-store")).statusCode, 404);
  assert.deepEqual(names(await search(`store_id=${id("mgroad")}`, "no-such-product")), []);
  const half = await setup({ store_id: id("mgroad"), product_id, stock: 1, users: 1, lat: 12 });
  assert.equal(half.statusCode, 400);
});
