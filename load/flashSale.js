// A flash sale in one minute. Three things happen at the same time:
//   browse  people look at the product list, at a steady rate
//   rush    after 10 seconds, everyone tries to reserve the same product at once
//   buy     other people reserve, pay and wait for their confirmation
//
// Usage: npm run load -- -e BASE_URL=<server address> [-e BUYERS=500] [-e UNITS=100]
import { sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";
import { createProduct, get, post } from "./common.js";

const BUYERS = Number(__ENV.BUYERS || 500);
const UNITS = Number(__ENV.UNITS || 100);
const BROWSE_PER_SECOND = Number(__ENV.BROWSE_PER_SECOND || 20);
const ORDERS_PER_SECOND = Number(__ENV.ORDERS_PER_SECOND || 1);

const reserved = new Counter("units_reserved");
const soldOut = new Counter("answers_sold_out");
const tooBusy = new Counter("answers_too_busy");
const orderDone = new Rate("orders_finished");
const orderSeconds = new Trend("order_seconds");

export const options = {
  scenarios: {
    browse: {
      executor: "constant-arrival-rate",
      exec: "browse",
      rate: BROWSE_PER_SECOND,
      duration: "50s",
      preAllocatedVUs: 50,
      maxVUs: 200,
    },
    rush: {
      executor: "per-vu-iterations",
      exec: "rush",
      vus: BUYERS,
      iterations: 1,
      startTime: "10s",
      maxDuration: "40s",
    },
    buy: {
      executor: "constant-arrival-rate",
      exec: "buy",
      rate: ORDERS_PER_SECOND,
      duration: "40s",
      preAllocatedVUs: 20,
      maxVUs: 60,
    },
  },
  // k6 exits with an error if one of these is broken.
  thresholds: {
    units_reserved: [`count<=${UNITS}`], // Zero oversell.
    http_req_failed: ["rate<0.01"],
    orders_finished: ["rate>0.99"],
    // These two print the numbers for each part of the test.
    "http_req_duration{scenario:browse}": ["p(95)<5000"],
    "http_req_duration{scenario:rush}": ["p(95)<20000"],
    "http_req_duration{scenario:buy}": ["p(95)<20000"],
  },
  summaryTrendStats: ["med", "p(95)", "max"],
};

export function setup() {
  const data = { flash: createProduct("flash", UNITS, BUYERS), normal: createProduct("normal", 10000, 100) };
  sleep(3); // The product list learns about new products from events.
  return data;
}

export function browse({ flash }) {
  get(`/api/stores/${flash.item.store_id}/products`, "/api/stores/:id/products");
}

export function rush({ flash }) {
  const token = flash.tokens[__VU % flash.tokens.length];
  const response = post("/api/cart/reserve", { ...flash.item, qty: 1 }, token);
  if (response.status === 200) reserved.add(1);
  if (response.status === 409) soldOut.add(1);
  if (response.status === 429) tooBusy.add(1);
}

export function buy({ normal }) {
  const token = normal.tokens[Math.floor(Math.random() * normal.tokens.length)];
  const start = Date.now();
  const hold = post("/api/cart/reserve", { ...normal.item, qty: 1 }, token);
  if (hold.status !== 200) return orderDone.add(hold.status === 429); // Told to come back: fine.

  const reservation_id = hold.json("reservation_id");
  const key = { "Idempotency-Key": reservation_id };
  const order = post("/api/checkout", { reservation_id }, token, key);
  if (order.status !== 200) return orderDone.add(order.status === 429);

  let status = order.json("status");
  for (let i = 0; i < 20 && status === "PENDING_PAYMENT"; i++) {
    sleep(1);
    status = get(`/api/orders/${order.json("id")}`, "/api/orders/:id", token).json("status");
  }
  // The mock provider fails a small share of payments on purpose, so FAILED is also a result.
  orderDone.add(status === "CONFIRMED" || status === "FAILED");
  orderSeconds.add((Date.now() - start) / 1000);
}

export function handleSummary({ metrics }) {
  const value = (name, stat) => metrics[name]?.values[stat] ?? 0;
  const part = (name) => {
    const { med, "p(95)": p95, max } = metrics[`http_req_duration{scenario:${name}}`]?.values ?? {};
    const ms = (time) => `${Math.round(time ?? 0)} ms`.padStart(9);
    return `  ${name.padEnd(8)}${ms(med)}${ms(p95)}${ms(max)}`;
  };
  const sold = value("units_reserved", "count");
  const failed = Object.values(metrics).flatMap(({ thresholds }) => Object.values(thresholds ?? {}));
  const text = [
    "",
    `${BUYERS} buyers rush for ${UNITS} units, ${BROWSE_PER_SECOND} views/s, ${ORDERS_PER_SECOND} orders/s`,
    "",
    `  requests      ${value("http_reqs", "count")}, ${value("http_reqs", "rate").toFixed(1)} per second`,
    `  errors        ${(value("http_req_failed", "rate") * 100).toFixed(2)}%`,
    `  p95           ${Math.round(value("http_req_duration", "p(95)"))} ms`,
    `  units sold    ${sold} of ${UNITS}`,
    `  oversold      ${Math.max(sold - UNITS, 0)}`,
    `  sold out      ${value("answers_sold_out", "count")}`,
    `  too busy      ${value("answers_too_busy", "count")}`,
    `  orders done   ${(value("orders_finished", "rate") * 100).toFixed(1)}%, median ${value("order_seconds", "med").toFixed(1)} s`,
    `  not started   ${value("dropped_iterations", "count")}`,
    "",
    `  ${"".padEnd(8)}${"median".padStart(9)}${"p95".padStart(9)}${"max".padStart(9)}`,
    part("browse"),
    part("rush"),
    part("buy"),
    "",
    failed.every(({ ok }) => ok) ? "PASS" : "FAIL: a threshold was broken",
    "",
  ].join("\n");
  return { stdout: text, "/results/summary.json": JSON.stringify(metrics, null, 2) };
}
