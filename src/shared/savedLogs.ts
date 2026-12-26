import { pool } from "./db.ts";
import { putBack, takeLines } from "./logBuffer.ts";

// Writes the kept log lines to the database. If it is down, they stay in memory until it is
// back, so we can still read later what happened during the outage.
export async function saveLogs(): Promise<void> {
  const lines = takeLines();
  if (lines.length === 0) return;
  try {
    await pool.query(
      `INSERT INTO ops.logs (logged_at, service, level, message, error, correlation_id, data)
       SELECT logged_at, service, level, message, error, correlation_id, data
       FROM jsonb_to_recordset($1::jsonb) AS line(
         logged_at timestamptz, service text, level text, message text, error text,
         correlation_id text, data jsonb)`,
      [JSON.stringify(lines)],
    );
  } catch (error) {
    putBack(lines);
    throw error;
  }
}
