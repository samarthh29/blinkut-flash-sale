// Wipes the catalog on a server and rebuilds it from events.
// Usage: npm run rebuild -- <server address>. ADMIN_TOKEN in .env must match the server's.
import { requireEnv } from "../src/shared/env.ts";

const baseUrl = process.argv[2]?.replace(/\/$/, "");
if (!baseUrl) throw new Error("Usage: npm run rebuild -- <server address>");

const start = performance.now();
const response = await fetch(`${baseUrl}/api/admin/catalog/rebuild`, {
  method: "POST",
  headers: { "x-admin-token": requireEnv("ADMIN_TOKEN") },
});
console.log(response.status, await response.text());
if (response.status !== 202) process.exit(1);

// Done when no events are waiting to be sent. The catalog reads them within a moment.
let waiting: number;
do {
  await new Promise((resolve) => setTimeout(resolve, 500));
  const health = (await (await fetch(`${baseUrl}/health`)).json()) as { events_waiting: number };
  waiting = health.events_waiting;
  console.log(`Events still to send: ${waiting}`);
} while (waiting > 0);
console.log(`All events sent again in ${((performance.now() - start) / 1000).toFixed(1)}s`);
