import type { FastifyInstance } from "fastify";
import { pool } from "./db.ts";

// Docker calls this to check that a service is up and can reach its database.
export function healthRoute(app: FastifyInstance): void {
  app.get("/health", { logLevel: "warn" }, async () => {
    await pool.query("SELECT 1");
    return { status: "ok" };
  });
}
