// A flash sale through the waiting room on a running deployment, over real HTTP.
// Everyone joins at once, waits for their turn, and then reserves one unit.
// Usage: npm run test:flash -- <server address> [buyers] [units]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const [address, buyers = "500", units = "100"] = process.argv.slice(2);
const baseUrl = address?.replace(/\/$/, "");
if (!baseUrl) throw new Error("Usage: npm run test:flash -- <server address> [buyers] [units]");
const BUYERS = Number(buyers);
const UNITS = Number(units);

let tooBusy = 0;

async function post(path: string, body: object, headers: Record<string, string> = {}) {
  while (true) {
    const response = await fetch(baseUrl + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const answer = (await response.json()) as any;
    if (response.status !== 429) return { status: response.status, answer };
    tooBusy++;
    await sleep(Number(response.headers.get("retry-after")) * 1000);
  }
}

const run = randomUUID();
const item = { store_id: `live-test-store-${run}`, product_id: `live-test-product-${run}` };
const setup = await post("/api/eval/setup", { ...item, stock: UNITS, users: BUYERS, flash: true });
assert.equal(setup.status, 200, "eval/setup failed. Is EVAL_ENABLED=true on the server?");
const tokens: string[] = setup.answer.users.map((user: { token: string }) => user.token);

const direct = await post("/api/cart/reserve", { ...item, qty: 1 }, { authorization: `Bearer ${tokens[0]}` });
assert.equal(direct.status, 403, "a flash product must not be sold without a pass");

// The waiting room learns about the product from an event, so give that a moment.
const auth = { authorization: `Bearer ${tokens[0]}` };
while ((await post("/api/waiting-room", item, auth)).status === 404) await sleep(300);

const start = performance.now();
const reserveMs: number[] = [];
let visits = 0;

async function buy(token: string): Promise<"bought" | "sold out"> {
  const headers = { authorization: `Bearer ${token}` };
  while (true) {
    visits++;
    const { status, answer } = await post("/api/waiting-room", item, headers);
    assert.equal(status, 200);
    if (answer.status === "sold_out") return "sold out";
    if (answer.status === "waiting") {
      await sleep(answer.retry_after * 1000);
      continue;
    }
    const reserveStart = performance.now();
    const pass = { ...headers, "x-waiting-room-pass": answer.pass };
    const result = await post("/api/cart/reserve", { ...item, qty: 1 }, pass);
    reserveMs.push(performance.now() - reserveStart);
    assert.ok([200, 409].includes(result.status), `reserve answered ${result.status}`);
    return result.status === 200 ? "bought" : "sold out";
  }
}

const results = await Promise.all(tokens.map(buy));
const seconds = ((performance.now() - start) / 1000).toFixed(1);
const bought = results.filter((result) => result === "bought").length;
reserveMs.sort((a, b) => a - b);
const at = (share: number) => Math.round(reserveMs[Math.floor((reserveMs.length - 1) * share)] ?? 0);

console.log(`${BUYERS} buyers, ${UNITS} units: ${bought} bought in ${seconds}s, ${BUYERS - bought} sold out`);
console.log(`${reserveMs.length} of ${BUYERS} buyers reached reserve, which took ${at(0.5)}ms (p50), ${at(0.95)}ms (p95)`);
console.log(`${visits} waiting room visits, ${tooBusy} told to try again`);
assert.equal(bought, Math.min(UNITS, BUYERS));
console.log("PASS: every unit was sold once, and nobody got past the waiting room");
