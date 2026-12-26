// Protects a service in a rush. All three answer 429 with a Retry-After header:
//   refuseLate   the line is too long: this request has already waited too long
//   Gate         the database is stuck: requests are not getting done at all
//   UserLimiter  one buyer (or their script) sends too much
import type { FastifyReply, FastifyRequest } from "fastify";
import { numberEnv } from "./env.ts";

// Patient on purpose. On our small server, receiving a request costs about half as much as
// serving it. With a limit of 5 seconds, a rush of 2,000 buyers for 1,000 units sold only 127,
// because the time went into turning people away.
const MAX_WAIT_MS = numberEnv("MAX_WAIT_MS", 15_000);
const STUCK_MS = 3000;

// Our gateway stamps every request with its arrival time, because in a rush most of the
// waiting happens there, before we can see the request.
export function arrivedAt(request: FastifyRequest): number {
  const stamp = Number(request.headers["x-request-start"]);
  return stamp > 0 ? Math.min(stamp, Date.now()) : Date.now();
}

export function tryLater(reply: FastifyReply, error: string, seconds: number) {
  return reply.code(429).header("retry-after", String(seconds)).send({ error });
}

export function tooBusy(reply: FastifyReply) {
  // 1 to 3 seconds at random, so that everyone we turn away does not come back together.
  return tryLater(reply, "Too busy, please try again", 1 + Math.floor(Math.random() * 3));
}

// Runs before anything else, so a request that is already late costs us as little as possible.
export async function refuseLate(request: FastifyRequest, reply: FastifyReply) {
  if (Date.now() - arrivedAt(request) > MAX_WAIT_MS) return tooBusy(reply);
}

// Lets a fixed number of requests work at the same time. The others wait their turn, first
// come first served. If a turn does not come within 3 seconds, the work is stuck: whoever is
// waiting gives up, and newcomers are refused at once until something finishes again.
export class Gate {
  readonly #maxActive: number;
  readonly #waiting = new Set<() => void>();
  #active = 0;
  #lastProgress = 0;

  constructor(maxActive: number) {
    this.#maxActive = maxActive;
  }

  // Returns undefined, without running the work, if its turn did not come.
  async run<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (this.#active < this.#maxActive) {
      this.#active++;
      this.#lastProgress = Date.now();
    } else {
      const stuck = Date.now() - this.#lastProgress > STUCK_MS;
      if (stuck || !(await this.#waitForTurn())) return undefined;
    }

    try {
      return await work();
    } finally {
      this.#lastProgress = Date.now();
      // Hand our place to the first in line, or free it if nobody waits.
      const next = this.#waiting.values().next().value;
      if (next) next();
      else this.#active--;
    }
  }

  #waitForTurn(): Promise<boolean> {
    return new Promise((resolve) => {
      const end = (myTurn: boolean) => {
        clearTimeout(timer);
        this.#waiting.delete(enter);
        resolve(myTurn);
      };
      const enter = () => end(true);
      const timer = setTimeout(() => end(false), STUCK_MS);
      this.#waiting.add(enter);
    });
  }
}

const WINDOW_MS = 10_000;

// Counts requests per user in windows of 10 seconds, and starts again at 0 in each window.
// The counts are in this process's memory. With several copies of a service, each would
// allow the full limit; counting in Redis would fix that, at the cost of a call per request.
export class UserLimiter {
  readonly #limit: number;
  readonly #counts = new Map<string, number>();
  #windowEnd = 0;

  constructor(limit = numberEnv("USER_REQUESTS_PER_10S", 100)) {
    this.#limit = limit;
  }

  // Returns 0 if the user may go on, or how many seconds they should wait.
  check(userId: string): number {
    const now = Date.now();
    if (now >= this.#windowEnd) {
      this.#counts.clear();
      this.#windowEnd = now + WINDOW_MS;
    }
    const count = (this.#counts.get(userId) ?? 0) + 1;
    this.#counts.set(userId, count);
    return count <= this.#limit ? 0 : Math.ceil((this.#windowEnd - now) / 1000);
  }
}
