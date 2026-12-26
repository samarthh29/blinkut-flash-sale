// Turns the saved counts into the numbers people ask for.
import { pool } from "../shared/db.ts";
import { BUCKET_LIMITS_MS } from "../shared/metrics.ts";

interface Row {
  bin: number; // Start of the time step, in seconds.
  service: string;
  route: string;
  status: number;
  requests: number;
  buckets: number[];
}

export interface Numbers {
  requests: number;
  errors: number; // 5xx: we failed.
  too_busy: number; // 429: we turned someone away on purpose.
  conflicts: number; // 409: mostly "sold out", a correct answer.
  p50_ms: number | null;
  p95_ms: number | null;
}

export interface Metrics {
  from: string;
  to: string;
  step_seconds: number;
  total: Numbers;
  timeline: (Numbers & { at: string })[];
  routes: (Numbers & { service: string; route: string })[];
}

// Postgres cannot add up arrays, so we add up each position: sum(buckets[1]), sum(buckets[2])...
const SUM_BUCKETS = [...BUCKET_LIMITS_MS, Infinity]
  .map((_, i) => `sum(buckets[${i + 1}])::int`)
  .join(", ");

export async function readMetrics(from: Date, to: Date, stepSeconds: number): Promise<Metrics> {
  const { rows } = await pool.query<Row>(
    `SELECT (floor(extract(epoch FROM saved_at) / $3) * $3)::int AS bin,
            service, route, status, sum(requests)::int AS requests, ARRAY[${SUM_BUCKETS}] AS buckets
     FROM ops.request_counts
     WHERE saved_at >= $1 AND saved_at < $2
     GROUP BY 1, 2, 3, 4`,
    [from, to, stepSeconds],
  );

  // The totals and the timeline count only what comes from outside. Otherwise one checkout
  // would count four times, once for each service it passes through.
  const fromOutside = rows.filter((row) => row.route.includes(" /api/"));

  const timeline = [];
  const firstBin = Math.floor(from.getTime() / 1000 / stepSeconds) * stepSeconds;
  const byBin = Map.groupBy(fromOutside, (row) => row.bin);
  for (let bin = firstBin; bin * 1000 < to.getTime(); bin += stepSeconds) {
    timeline.push({ at: new Date(bin * 1000).toISOString(), ...addUp(byBin.get(bin) ?? []) });
  }

  const byRoute = Map.groupBy(rows, (row) => `${row.service} ${row.route}`);
  const routes = [...byRoute.values()]
    .map((group) => ({ service: group[0]!.service, route: group[0]!.route, ...addUp(group) }))
    .sort((a, b) => b.requests - a.requests);

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    step_seconds: stepSeconds,
    total: addUp(fromOutside),
    timeline,
    routes,
  };
}

function addUp(rows: Row[]): Numbers {
  const count = (test: (status: number) => boolean) =>
    rows.reduce((sum, row) => sum + (test(row.status) ? row.requests : 0), 0);
  const buckets = BUCKET_LIMITS_MS.concat(Infinity).map((_, i) =>
    rows.reduce((sum, row) => sum + row.buckets[i]!, 0),
  );
  return {
    requests: count(() => true),
    errors: count((status) => status >= 500),
    too_busy: count((status) => status === 429),
    conflicts: count((status) => status === 409),
    p50_ms: percentile(buckets, 0.5),
    p95_ms: percentile(buckets, 0.95),
  };
}

// Estimates how long the given share of requests took at most. We know only the bucket, not the
// exact time, so we assume that the requests in it are spread evenly. Prometheus does the same.
export function percentile(buckets: number[], share: number): number | null {
  const total = buckets.reduce((sum, count) => sum + count, 0);
  if (total === 0) return null;

  let left = total * share;
  for (const [i, count] of buckets.entries()) {
    const start = BUCKET_LIMITS_MS[i - 1] ?? 0;
    const end = BUCKET_LIMITS_MS[i] ?? start; // The last bucket has no end, so use its start.
    if (left <= count) return Math.round(start + (end - start) * (left / count));
    left -= count;
  }
  return BUCKET_LIMITS_MS.at(-1)!;
}
