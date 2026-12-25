import type { FastifyInstance } from "fastify";
import { pool } from "./db.ts";

// Docker and Render call this to check that a service is up and can reach its database.
// "version" is the commit that is running, so we can tell when a deploy has finished.
// A service can add its own details.
export function healthRoute(
  app: FastifyInstance,
  details: () => Promise<object> = async () => ({}),
): void {
  app.get("/health", { logLevel: "warn" }, async () => {
    await pool.query("SELECT 1");
    return {
      status: "ok",
      version: process.env.RENDER_GIT_COMMIT ?? "local",
      ...(await details()),
    };
  });
}
