import { createApp } from "../shared/app.ts";
import { readUserId } from "../shared/auth.ts";
import { pool } from "../shared/db.ts";
import { healthRoute } from "../shared/health.ts";
import { measureRequests } from "../shared/metrics.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { logger: boolean }) {
  const app = createApp("notification", options);
  measureRequests(app, "notification");
  healthRoute(app);

  // The buyer's own messages, newest first.
  app.get("/api/notifications", async (request, reply) => {
    const userId = await readUserId(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "Missing or invalid token" });

    const result = await pool.query(
      `SELECT order_id, type, message, created_at FROM notification.notifications
       WHERE user_id = $1 ORDER BY created_at DESC, event_id LIMIT 100`,
      [userId],
    );
    return { notifications: result.rows };
  });

  return app;
}
