// Finds how many reserves per second the server can take. Every buyer wants one unit of the
// same product, and the rate goes up every 10 seconds. The limit is where answers get slow.
//
// Usage: npm run load:limit -- -e BASE_URL=<server address> [-e STEPS=20,40,60,80,100]
import exec from "k6/execution";
import { sleep } from "k6";
import { Rate } from "k6/metrics";
import { createProduct, post } from "./common.js";

const STEPS = (__ENV.STEPS || "20,40,60,80,100").split(",").map(Number);
const STEP_SECONDS = 10;

const tooBusy = new Rate("too_busy");

export const options = {
  scenarios: Object.fromEntries(
    STEPS.map((rate, i) => [
      `rate_${rate}`,
      {
        executor: "constant-arrival-rate",
        rate,
        duration: `${STEP_SECONDS}s`,
        startTime: `${i * (STEP_SECONDS + 2)}s`,
        preAllocatedVUs: rate * 2,
        maxVUs: rate * 10,
        gracefulStop: "20s",
      },
    ]),
  ),
  thresholds: Object.fromEntries(
    STEPS.flatMap((rate) => [
      [`http_req_duration{scenario:rate_${rate}}`, ["p(95)<60000"]],
      [`http_req_failed{scenario:rate_${rate}}`, ["rate<0.01"]],
      [`too_busy{scenario:rate_${rate}}`, ["rate<=1"]], // Only here to get the number per step.
    ]),
  ),
  summaryTrendStats: ["med", "p(95)", "max"],
};

export function setup() {
  const stock = Number(__ENV.STOCK || 100000);
  const product = createProduct("limit", stock, 1000);
  sleep(2);
  return product;
}

export default function ({ item, tokens }) {
  const token = tokens[exec.scenario.iterationInTest % tokens.length];
  const response = post("/api/cart/reserve", { ...item, qty: 1 }, token);
  tooBusy.add(response.status === 429);
}

export function handleSummary({ metrics }) {
  const lines = STEPS.map((rate) => {
    const { med, "p(95)": p95 } = metrics[`http_req_duration{scenario:rate_${rate}}`]?.values ?? {};
    const percent = (name) => ((metrics[`${name}{scenario:rate_${rate}}`]?.values.rate ?? 0) * 100).toFixed(1);
    return [
      `  ${String(rate).padStart(4)}/s`,
      `median ${Math.round(med ?? 0)} ms`,
      `p95 ${Math.round(p95 ?? 0)} ms`,
      `errors ${percent("http_req_failed")}%`,
      `too busy ${percent("too_busy")}%`,
    ].join("   ");
  });
  const dropped = metrics.dropped_iterations?.values.count ?? 0;
  if (dropped > 0) lines.push("", `  ${dropped} requests not sent: k6 was still waiting for answers`);
  return { stdout: ["", "Reserves per second, one product", "", ...lines, ""].join("\n") };
}
