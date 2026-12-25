// Sends a signed payment webhook, like an outside payment provider would. For demos.
// Usage: npm run webhook -- <server address> <order id> [succeeded|failed]
import { randomUUID } from "node:crypto";
import { signWebhook } from "../src/shared/webhookSignature.ts";

const [baseUrl, orderId, status = "succeeded"] = process.argv.slice(2);
if (!baseUrl || !orderId) {
  throw new Error("Usage: npm run webhook -- <server address> <order id> [succeeded|failed]");
}

const body = JSON.stringify({ event_id: `evt_${randomUUID()}`, order_id: orderId, status });
const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/payments/webhook`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-signature": signWebhook(body) },
  body,
});
console.log(response.status, await response.text());
