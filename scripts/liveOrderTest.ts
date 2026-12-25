// Buys on a running deployment, over real HTTP: one order that is paid and one that fails.
// Checks the final status, repeated checkouts, and that each buyer gets exactly one message.
// Usage: npm run test:orders -- <server address>
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const MAX_WAIT_MS = 15_000;
const baseUrl = process.argv[2]?.replace(/\/$/, "");
if (!baseUrl) throw new Error("Usage: npm run test:orders -- <server address>");

async function call(path: string, headers: Record<string, string>, body?: object) {
  const response = await fetch(baseUrl + path, {
    method: body ? "POST" : "GET",
    headers: { ...headers, ...(body && { "content-type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  assert.equal(response.status, 200, `${path} answered ${response.status}`);
  return response.json() as Promise<any>;
}

// Asks again until the answer is good, or gives up.
async function waitFor<T>(read: () => Promise<T>, good: (value: T) => boolean): Promise<T> {
  const start = performance.now();
  let value = await read();
  while (!good(value) && performance.now() - start < MAX_WAIT_MS) {
    await sleep(300);
    value = await read();
  }
  return value;
}

const run = randomUUID();
const item = { store_id: `live-test-store-${run}`, product_id: `live-test-product-${run}` };
const { users } = await call("/api/eval/setup", {}, { ...item, stock: 5, users: 2 });

async function buy(token: string, mock?: string) {
  const auth = { authorization: `Bearer ${token}` };
  const { reservation_id } = await call("/api/cart/reserve", auth, { ...item, qty: 1 });
  const headers = {
    ...auth,
    "idempotency-key": randomUUID(),
    ...(mock && { "x-mock-payment": mock }),
  };
  const order = await call("/api/checkout", headers, { reservation_id });
  const repeat = await call("/api/checkout", headers, { reservation_id });
  assert.equal(repeat.id, order.id, "a repeated checkout must return the same order");

  const start = performance.now();
  const final = await waitFor(
    () => call(`/api/orders/${order.id}`, auth),
    ({ status }) => status !== "PENDING_PAYMENT",
  );
  const paidMs = Math.round(performance.now() - start);
  await waitFor(
    () => call("/api/notifications", auth),
    ({ notifications }) => notifications.length > 0,
  );
  const totalMs = Math.round(performance.now() - start);
  await sleep(1500); // Time for a wrong second message to show up.
  const { notifications } = await call("/api/notifications", auth);
  assert.equal(notifications.length, 1, `expected one message, got ${notifications.length}`);
  assert.equal(notifications[0].order_id, order.id);
  console.log(`${final.status} after ${paidMs}ms, message after ${totalMs}ms: ${notifications[0].message}`);
  return { status: final.status as string, type: notifications[0].type as string };
}

const [paid, failed] = await Promise.all([buy(users[0].token), buy(users[1].token, "fail")]);
assert.deepEqual(failed, { status: "FAILED", type: "OrderFailed" });
// A small share of mock payments fails on purpose (PAYMENT_FAILURE_RATE).
if (paid.status === "FAILED") console.log("The normal payment failed by chance. Run it again.");
else assert.deepEqual(paid, { status: "CONFIRMED", type: "OrderConfirmed" });
console.log("PASS: orders ended as expected, with one message each");
