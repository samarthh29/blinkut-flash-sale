// Chaos test: breaks things in the middle of a sale and checks that nothing is lost or doubled.
//
//   1. Kills catalog and notification while they hold events they have not finished.
//   2. Kills checkout while payments are on their way.
//   3. Sends an event that can never be handled.
//   4. Restarts Redis, which then has forgotten everything.
//
// Uses its own Postgres and Redis containers and its own ports, so your data is not touched.
// Usage: npm run test:chaos (needs Docker, takes about a minute)
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { createClient } from "redis";

const BUYERS = 300;
const UNITS = 200;
const DB_PORT = 15432;
const REDIS_PORT = 16379;
const PORTS = { inventory: 13000, checkout: 13001, payment: 13002, catalog: 13003, notification: 13004 };
type Service = keyof typeof PORTS;
const url = (service: Service) => `http://127.0.0.1:${PORTS[service]}`;

const run = randomUUID().slice(0, 8);
const containers = { db: `chaos-db-${run}`, redis: `chaos-redis-${run}` };
const logs = mkdtempSync(join(tmpdir(), "chaos-"));
const secret = () => randomBytes(32).toString("hex");
const env = {
  ...process.env,
  DATABASE_URL: `postgresql://postgres:chaos@127.0.0.1:${DB_PORT}/postgres`,
  REDIS_HOST: "127.0.0.1",
  REDIS_PORT: String(REDIS_PORT),
  INVENTORY_URL: url("inventory"),
  CHECKOUT_URL: url("checkout"),
  PAYMENT_URL: url("payment"),
  WEBHOOK_URL: `${url("checkout")}/api/payments/webhook`,
  PAYMENT_DELAY_MS: "500",
  PAYMENT_FAILURE_RATE: "0.1",
  PAYMENT_TIMEOUT_SECONDS: "10",
  EVAL_ENABLED: "true",
  AUTH_SECRET: secret(),
  SERVICE_TOKEN: secret(),
  PAYMENT_WEBHOOK_SECRET: secret(),
};

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" });
const processes = new Map<Service, ChildProcess>();

const started = performance.now();
const say = (text: string) =>
  console.log(`${((performance.now() - started) / 1000).toFixed(1).padStart(5)}s  ${text}`);

async function waitUntil(what: string, check: () => Promise<boolean>, maxMs = 30_000): Promise<void> {
  const start = performance.now();
  while (!(await check().catch(() => false))) {
    if (performance.now() - start > maxMs) throw new Error(`Waited too long: ${what}`);
    await sleep(200);
  }
}

async function start(service: Service): Promise<void> {
  const log = openSync(join(logs, `${service}.log`), "a");
  const child = spawn(process.execPath, [`src/${service}/server.ts`], {
    env: { ...env, PORT: String(PORTS[service]) },
    stdio: ["ignore", log, log],
  });
  processes.set(service, child);
  await waitUntil(`${service} starts`, async () => {
    if (child.exitCode !== null) throw new Error(`${service} stopped`);
    // Any answer will do. The payment mock has no /health.
    return (await fetch(`${url(service)}/health`)).status > 0;
  });
}

// SIGKILL: the process gets no chance to finish anything, like a crash or a power cut.
async function kill(service: Service): Promise<void> {
  const child = processes.get(service)!;
  child.kill("SIGKILL");
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
}

const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: 5 });
db.on("error", () => {}); // The container is removed while we may still be connected.
const count = async (sql: string) => Number((await db.query(sql)).rows[0].count);

const deadLetters = () => count("SELECT count(*) FROM ops.dead_letters");

const redis = createClient({ socket: { host: "127.0.0.1", port: REDIS_PORT, reconnectStrategy: 200 } });
redis.on("error", () => {}); // Expected while we restart it.

// Kills a consumer that has received events, but not told Redis that it finished them.
// Handling normally takes a few milliseconds, so we lock its table to catch it in the middle.
async function killMidEvent(service: Service, stream: string, table: string): Promise<void> {
  const locker = await db.connect();
  try {
    await locker.query("BEGIN");
    await locker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    let held = 0;
    await waitUntil(`${service} receives events`, async () => {
      held = (await redis.xPending(stream, service)).pending;
      return held > 0;
    });
    await kill(service);
    say(`KILLED ${service} with ${held} unfinished event(s) in its hands`);
  } finally {
    // From here Postgres may still save what the dead process had asked for. Then the events come
    // back although they were already handled, which is the hardest case for "exactly one message".
    await locker.query("ROLLBACK");
    locker.release();
  }
  await sleep(2500); // The sale goes on without it.
  await start(service);
  // Checked here and not only at the end, because the replay after losing Redis would hide a loss.
  await waitUntil(`${service} finishes them`, async () => (await redis.xPending(stream, service)).pending === 0);
  say(`${service} is back and has finished them`);
}

const seen = { retries: 0, soldOut: 0, orders: 0 };

// A patient app: if a service is down or busy, it sends the same request again.
async function send(address: string, token: string, body: object, headers: Record<string, string> = {}) {
  for (let tries = 0; tries < 60; tries++) {
    try {
      const response = await fetch(address, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers },
        body: JSON.stringify(body),
      });
      const answer = (await response.json()) as any;
      if (response.status !== 429 && response.status < 500) return { status: response.status, answer };
    } catch {
      // The connection failed.
    }
    seen.retries++;
    await sleep(500);
  }
  throw new Error(`${address} did not come back`);
}

async function buy(token: string): Promise<void> {
  const held = await send(`${url("inventory")}/api/cart/reserve`, token, { ...item, qty: 1 });
  if (held.status === 409) {
    seen.soldOut++;
    return;
  }
  assert.equal(held.status, 200);
  // The same key every time, so a retry can never make a second order.
  const headers = { "idempotency-key": randomUUID() };
  const { reservation_id } = held.answer;
  const order = await send(`${url("checkout")}/api/checkout`, token, { reservation_id }, headers);
  assert.equal(order.status, 200, JSON.stringify(order.answer));
  seen.orders++;
}

const item = { store_id: "chaos-store", product_id: "chaos-product" };

async function main(): Promise<void> {
  say("Starting Postgres, Redis and 5 services");
  docker("run", "-d", "--name", containers.db, "-e", "POSTGRES_PASSWORD=chaos",
    "-p", `127.0.0.1:${DB_PORT}:5432`, "postgres:18-alpine");
  // Without --save it keeps nothing on disk, like the free Redis of the live site.
  docker("run", "-d", "--name", containers.redis, "-p", `127.0.0.1:${REDIS_PORT}:6379`,
    "redis:8.12-alpine", "redis-server", "--save", "");
  await waitUntil("Postgres starts", async () => (await db.query("SELECT 1")).rowCount === 1);
  execFileSync(process.execPath, ["src/inventory/migrate.ts"], { env });
  await redis.connect();
  await start("inventory");
  await Promise.all([start("checkout"), start("payment"), start("catalog"), start("notification")]);

  const setup = await send(`${url("inventory")}/api/eval/setup`, "", { ...item, stock: UNITS, users: BUYERS });
  assert.equal(setup.status, 200);
  const tokens: string[] = setup.answer.users.map((user: { token: string }) => user.token);

  say(`Sale starts: ${BUYERS} buyers for ${UNITS} units, over 24 seconds`);
  const sale = Promise.all(
    tokens.map(async (token, i) => {
      await sleep((i * 24_000) / BUYERS);
      await buy(token);
    }),
  );
  sale.catch(() => {}); // Reported by the "await sale" below.

  await sleep(1000);
  await killMidEvent("catalog", "stock-events", "catalog.products");
  await killMidEvent("notification", "order-events", "notification.notifications");

  const broken = { event_id: "broken-1", type: "OrderFailed", occurred_at: new Date().toISOString(),
    data: { order_id: "not-a-real-id", user_id: "nobody" } };
  await redis.xAdd("order-events", "*", { event: JSON.stringify(broken) });
  say("SENT a broken event that notification can never handle");

  const open = await count("SELECT count(*) FROM checkout.orders WHERE status = 'PENDING_PAYMENT'");
  await kill("checkout");
  say(`KILLED checkout with ${open} order(s) waiting for payment`);
  await sleep(2500);
  await start("checkout");
  say("checkout is back");

  await waitUntil("the broken event is set aside", async () => (await deadLetters()) === 1);
  say("The broken event was set aside, and the ones behind it go on");

  docker("restart", "-t", "0", containers.redis);
  say("RESTARTED Redis: all streams are gone");

  await sale;
  say(`Sale over: ${seen.orders} orders, ${seen.soldOut} sold out, ${seen.retries} requests sent again`);

  await waitUntil("everything settles", async () => {
    const busy = await count(`SELECT
      (SELECT count(*) FROM checkout.orders WHERE status = 'PENDING_PAYMENT') +
      (SELECT count(*) FROM inventory.outbox WHERE published_at IS NULL) +
      (SELECT count(*) FROM checkout.outbox WHERE published_at IS NULL) AS count`);
    const [stock, order] = await Promise.all([
      redis.xInfoGroups("stock-events"),
      redis.xInfoGroups("order-events"),
    ]);
    // Both groups exist again, and have read and finished everything.
    const done = [stock[0], order[0]].every((group) => group && group.pending === 0 && group.lag === 0);
    return busy === 0 && done;
  }, 45_000);
  say("Everything has settled. Checking the numbers:");
  await check();
}

async function check(): Promise<void> {
  const { rows } = await db.query(`
    SELECT s.total, s.available, s.reserved, s.sold, s.version::int, c.available AS shown, c.version::int AS seen
    FROM inventory.stock AS s LEFT JOIN catalog.products AS c USING (store_id, product_id)`);
  const stock = rows[0];
  const confirmed = await count("SELECT count(*) FROM checkout.orders WHERE status = 'CONFIRMED'");
  const orders = await count("SELECT count(*) FROM checkout.orders");
  const messages = await count("SELECT count(*) FROM notification.notifications");
  const notified = await count(`
    SELECT count(*) FROM checkout.orders AS o JOIN notification.notifications AS n ON n.order_id = o.id
    WHERE n.type = CASE o.status WHEN 'CONFIRMED' THEN 'OrderConfirmed'
                                 WHEN 'FAILED' THEN 'OrderFailed' ELSE 'OrderRefunded' END`);

  const facts: [string, unknown, unknown][] = [
    ["orders saved = orders the buyers got", orders, seen.orders],
    ["units sold = paid orders", stock.sold, confirmed],
    ["units still on hold", stock.reserved, 0],
    ["sold + available = total", stock.sold + stock.available, stock.total],
    ["stock shown in the catalog = real stock", stock.shown, stock.available],
    ["last version the catalog saw = real version", stock.seen, stock.version],
    ["messages = orders", messages, orders],
    ["orders with a message that fits", notified, orders],
    ["events set aside (only the broken one)", await deadLetters(), 1],
  ];
  for (const [what, actual, expected] of facts) {
    console.log(`  ${actual === expected ? "ok  " : "BAD "} ${what}: ${actual} (expected ${expected})`);
  }
  assert.ok(facts.every(([, actual, expected]) => actual === expected), "some numbers are wrong");
  console.log("PASS: nothing was lost, oversold or sent twice");
}

async function cleanUp(): Promise<void> {
  for (const child of processes.values()) child.kill("SIGKILL");
  redis.destroy();
  await db.end();
  docker("rm", "-f", "-v", containers.db, containers.redis);
}

process.once("SIGINT", () => cleanUp().finally(() => process.exit(130)));
try {
  await main();
} catch (error) {
  console.error(`FAIL: ${(error as Error).message}\nLogs of the services: ${logs}`);
  process.exitCode = 1;
} finally {
  await cleanUp().catch((error) => console.error("Clean-up failed:", error.message));
}
