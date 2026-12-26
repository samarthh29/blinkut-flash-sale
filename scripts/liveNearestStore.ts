// Buyers who find a store sold out move on to the nearest one with stock, over real HTTP.
// 200 buyers all want one unit from the first of three stores, which have 50 units each.
// Usage: npm run test:nearest -- <server address>
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const baseUrl = process.argv[2]?.replace(/\/$/, "");
if (!baseUrl) throw new Error("Usage: npm run test:nearest -- <server address>");
const BUYERS = 200;
const UNITS = 50;

async function send(method: string, path: string, body?: object, token?: string) {
  while (true) {
    const response = await fetch(baseUrl + path, {
      method,
      headers: {
        ...(body && { "content-type": "application/json" }),
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: body && JSON.stringify(body),
    });
    const answer = (await response.json()) as any;
    if (response.status !== 429) return { status: response.status, answer };
    await sleep(Number(response.headers.get("retry-after")) * 1000);
  }
}

const run = randomUUID();
const product_id = `live-test-product-${run}`;
const stores = [
  { store_id: `live-test-mgroad-${run}`, lat: 12.9756, lng: 77.6068 },
  { store_id: `live-test-indiranagar-${run}`, lat: 12.9784, lng: 77.6408 },
  { store_id: `live-test-koramangala-${run}`, lat: 12.9352, lng: 77.6245 },
];
let tokens: string[] = [];
for (const store of stores) {
  const setup = await send("POST", "/api/eval/setup", { ...store, product_id, stock: UNITS, users: BUYERS });
  assert.equal(setup.status, 200, "eval/setup failed. Is EVAL_ENABLED=true on the server?");
  tokens = setup.answer.users.map((user: { token: string }) => user.token);
}

const sold = new Map(stores.map((store) => [store.store_id, 0]));
let nothing = 0;

async function buy(token: string): Promise<void> {
  let options = [stores[0]!.store_id];
  while (options.length > 0) {
    for (const store_id of options) {
      const { status } = await send("POST", "/api/cart/reserve", { store_id, product_id, qty: 1 }, token);
      if (status === 200) {
        sold.set(store_id, sold.get(store_id)! + 1);
        return;
      }
      assert.equal(status, 409);
    }
    const near = await send("GET", `/api/products/${product_id}/nearest-stores?store_id=${stores[0]!.store_id}`);
    assert.equal(near.status, 200);
    options = near.answer.stores.map((store: { store_id: string }) => store.store_id);
  }
  nothing++;
}

const start = performance.now();
await Promise.all(tokens.map(buy));
console.log(`${BUYERS} buyers done in ${((performance.now() - start) / 1000).toFixed(1)}s`);
for (const [store, units] of sold) console.log(`  ${units} of ${UNITS} from ${store.split("-")[2]}`);
console.log(`  ${nothing} found nothing left`);
assert.deepEqual([...sold.values()], [UNITS, UNITS, UNITS]);
assert.equal(nothing, BUYERS - 3 * UNITS);
console.log("PASS: every unit in all three stores was sold, and none twice");
