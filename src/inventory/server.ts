import { buildApp } from "./app.ts";
import { pool } from "./db.ts";

const app = buildApp({ evalEnabled: process.env.EVAL_ENABLED === "true", logger: true });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3000),
});

// When asked to stop, finish the current requests before exiting.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
  });
}
