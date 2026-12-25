import { buildApp } from "./app.ts";
import { pool } from "../shared/db.ts";
import { startSweeper } from "./sweeper.ts";

const app = buildApp({ evalEnabled: process.env.EVAL_ENABLED === "true", logger: true });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3000),
});
const stopSweeper = startSweeper(app.log);

// When asked to stop, finish the current requests and sweep before exiting.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await Promise.all([app.close(), stopSweeper()]);
    await pool.end();
  });
}
