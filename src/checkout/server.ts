import { pool } from "../shared/db.ts";
import { buildApp } from "./app.ts";

const app = buildApp({
  inventoryUrl: process.env.INVENTORY_URL ?? "http://127.0.0.1:3000",
  logger: true,
});

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3001),
});

// When asked to stop, finish the current requests before exiting.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
  });
}
