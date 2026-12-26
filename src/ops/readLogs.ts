import { pool } from "../shared/db.ts";
import { indiaTime } from "./time.ts";

const COLUMNS = "logged_at, service, level, message, error, correlation_id, data";

interface Row {
  logged_at: Date;
  service: string;
  level: string;
  message: string;
  error: string | null;
  correlation_id: string | null;
  data: Record<string, unknown>;
}

const toLine = ({ logged_at, ...row }: Row) => ({ at: indiaTime(logged_at), ...row });

export interface LogFilter {
  from: Date;
  to: Date;
  service?: string;
  level?: string;
  text?: string;
  limit: number;
}

export async function searchLogs({ from, to, service, level, text, limit }: LogFilter) {
  const { rows } = await pool.query<Row>(
    `SELECT ${COLUMNS} FROM ops.logs
     WHERE logged_at >= $1 AND logged_at < $2
       AND ($3::text IS NULL OR service = $3)
       AND ($4::text IS NULL OR level = $4)
       AND ($5::text IS NULL OR strpos(lower(concat_ws(' ', message, error, data)), lower($5)) > 0)
     ORDER BY logged_at, id LIMIT $6`,
    [from, to, service, level, text, limit],
  );
  return rows.map(toLine);
}

// Everything about one purchase, in order. The ID can be of the request, the order or the hold.
export async function followRequest(id: string) {
  const { rows } = await pool.query<Row>(
    `SELECT ${COLUMNS} FROM ops.logs
     WHERE correlation_id = $1 OR correlation_id IN (
       SELECT correlation_id FROM ops.logs
       WHERE data->>'order_id' = $1 OR data->>'reservation_id' = $1)
     ORDER BY logged_at, id LIMIT 200`,
    [id],
  );
  return rows.map(toLine);
}

// Counts equal lines, so 500 copies of one error take one line. Says when it began and ended,
// and gives one ID to follow.
export async function groupLogs(from: Date, to: Date) {
  const { rows } = await pool.query(
    `SELECT service, level, message, error, data->>'status' AS status, data->>'route' AS route,
            data->>'payment_status' AS payment_status, count(*)::int AS lines,
            min(logged_at) AS first, max(logged_at) AS last, min(correlation_id) AS example_id
     FROM ops.logs WHERE logged_at >= $1 AND logged_at < $2
     GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY min(logged_at) LIMIT 60`,
    [from, to],
  );
  return rows.map(({ first, last, ...row }) => ({
    ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)),
    first: indiaTime(first),
    last: indiaTime(last),
  }));
}
