// Lists the events that could not be handled, or sends them again.
// Usage: npm run dead-letters -- <server address> [replay]. ADMIN_TOKEN in .env must match the server's.
import { requireEnv } from "../src/shared/env.ts";

const [address, action = "list"] = process.argv.slice(2);
const baseUrl = address?.replace(/\/$/, "");
if (!baseUrl || !["list", "replay"].includes(action)) {
  throw new Error("Usage: npm run dead-letters -- <server address> [replay]");
}

const replay = action === "replay";
const response = await fetch(`${baseUrl}/api/ops/dead-letters${replay ? "/replay" : ""}`, {
  method: replay ? "POST" : "GET",
  headers: { "x-admin-token": requireEnv("ADMIN_TOKEN") },
});
const answer = (await response.json()) as any;
if (!response.ok) {
  console.error(response.status, answer);
  process.exit(1);
}
if (replay) console.log(`${answer.replayed} event(s) sent again`);
else if (answer.dead_letters.length === 0) console.log("No events are waiting");
else console.table(answer.dead_letters);
