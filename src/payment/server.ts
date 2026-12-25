import { numberEnv } from "../shared/env.ts";
import { buildApp } from "./app.ts";

const app = buildApp({
  webhookUrl: process.env.WEBHOOK_URL ?? "http://127.0.0.1:3001/api/payments/webhook",
  delayMs: numberEnv("PAYMENT_DELAY_MS", 1000),
  failureRate: numberEnv("PAYMENT_FAILURE_RATE", 0, 1),
  logger: true,
});

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3002),
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await app.close();
    // Payments still waiting are dropped. Checkout's payment timeout handles those orders.
    process.exit(0);
  });
}
