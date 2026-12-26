// Collects the evidence for "why did errors spike at 20:03?". It does not decide the cause: the
// AI that asked does that. This only puts the right facts side by side.
import { groupLogs } from "./readLogs.ts";
import { type Numbers, readMetrics } from "./readMetrics.ts";
import { indiaTime } from "./time.ts";

const MINUTE = 60_000;

const after = (date: Date, minutes: number) => new Date(date.getTime() + minutes * MINUTE);

export async function investigate(at: Date) {
  // People remember times roughly, so look 10 minutes both ways and compare with the hour before.
  const from = after(at, -10);
  const to = after(at, 10);
  const [around, hourBefore, logs] = await Promise.all([
    readMetrics(from, to, 60),
    readMetrics(after(from, -60), from, 3600),
    groupLogs(from, to),
  ]);

  const worst = around.timeline.reduce((a, b) => (b.errors > a.errors ? b : a));
  const usual = new Map(hourBefore.routes.map((r) => [`${r.service} ${r.route}`, short(r)]));

  return {
    looked_at: { from: indiaTime(from), to: indiaTime(to), time_zone: "India (UTC+05:30)" },
    worst_minute: worst.errors > 0
      ? { at: indiaTime(new Date(worst.at)), ...short(worst) }
      : "No failed requests (5xx) in this time",
    minutes: around.timeline
      .filter((minute) => minute.requests > 0)
      .map((minute) => ({ at: indiaTime(new Date(minute.at)), ...short(minute) })),
    routes: around.routes.map((route) => ({
      service: route.service,
      route: route.route,
      ...short(route),
      hour_before: usual.get(`${route.service} ${route.route}`) ?? "no requests",
    })),
    logs,
  };
}

// Leaves out what is zero, so the numbers that matter stand out.
function short({ requests, errors, too_busy, conflicts, p95_ms }: Numbers) {
  const all = { requests, errors, too_busy, sold_out_or_conflict: conflicts, p95_ms };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value));
}
