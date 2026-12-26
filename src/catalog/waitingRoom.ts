import type { FastifyInstance } from "fastify";
import { readUserId } from "../shared/auth.ts";
import { numberEnv } from "../shared/env.ts";
import { refuseLate, tryLater, UserLimiter } from "../shared/overload.ts";
import { createPass, PASS_SECONDS } from "../shared/pass.ts";
import type { Redis } from "../shared/redis.ts";
import { productLists } from "./products.ts";

const KEEP_SECONDS = 3600; // An unused line disappears after an hour.

// It works like the number machine at a bakery. Everyone takes the next number, and a sign
// says "now serving up to 120". The sign goes up by a fixed amount per second.
//
// Nobody has to push the sign: each visit works out how far it should be by now. It never gets
// more than one second ahead of the last number taken, so a quiet hour does not save up
// places, and a sudden rush still enters at the fixed speed.
//
// Redis runs a script as one step, so two people can never take the same number.
const VISIT_SCRIPT = `
  local time = redis.call('TIME')
  local now = time[1] + time[2] / 1000000
  local perSecond = tonumber(ARGV[2])

  local line = redis.call('HMGET', KEYS[1], 'last', 'serving', 'at')
  local last = tonumber(line[1]) or 0
  local serving = tonumber(line[2]) or perSecond
  serving = math.min(serving + (now - (tonumber(line[3]) or now)) * perSecond, last + perSecond)

  local number = tonumber(redis.call('HGET', KEYS[2], ARGV[1]))
  if not number then
    last = last + 1
    number = last
    redis.call('HSET', KEYS[2], ARGV[1], number)
  end

  redis.call('HSET', KEYS[1], 'last', last, 'serving', string.format('%.6f', serving),
    'at', string.format('%.6f', now))
  redis.call('EXPIRE', KEYS[1], ARGV[3])
  redis.call('EXPIRE', KEYS[2], ARGV[3])
  return {number, math.floor(serving)}`;

export class WaitingRoom {
  readonly #redis: Redis;
  readonly #perSecond: number;

  constructor(redis: Redis, perSecond = numberEnv("WAITING_ROOM_PER_SECOND", 10)) {
    this.#redis = redis;
    this.#perSecond = perSecond;
  }

  // The first visit takes a number. Later visits only look, so asking again never costs
  // you your place. Returns how many turns are left: 0 means it is your turn.
  async visit(userId: string, storeId: string, productId: string): Promise<number> {
    const line = `waiting-room:${JSON.stringify([storeId, productId])}`;
    const reply = (await this.#redis.eval(VISIT_SCRIPT, {
      keys: [line, `${line}:numbers`],
      arguments: [userId, String(this.#perSecond), String(KEEP_SECONDS)],
    })) as [number, number];
    return Math.max(reply[0] - reply[1], 0);
  }

  // When to ask again: about when it is your turn, but between 1 and 10 seconds.
  secondsUntil(position: number): number {
    return Math.min(Math.max(Math.ceil(position / this.#perSecond), 1), 10);
  }
}

interface VisitBody {
  store_id: string;
  product_id: string;
}

const bodySchema = {
  type: "object",
  required: ["store_id", "product_id"],
  properties: {
    store_id: { type: "string", minLength: 1 },
    product_id: { type: "string", minLength: 1 },
  },
};

const limiter = new UserLimiter();

// The app calls this again and again until the status is "ready". It reads the cached product
// list and Redis, so a long line puts no load on inventory or the database.
export function waitingRoomRoute(app: FastifyInstance, room: WaitingRoom): void {
  app.post<{ Body: VisitBody }>(
    "/api/waiting-room",
    { schema: { body: bodySchema }, onRequest: refuseLate },
    async (request, reply) => {
      const userId = await readUserId(request.headers.authorization);
      if (!userId) return reply.code(401).send({ error: "Missing or invalid token" });

      const wait = limiter.check(userId);
      if (wait > 0) return tryLater(reply, "Too many requests", wait);

      const { store_id: storeId, product_id: productId } = request.body;
      const list = JSON.parse(await productLists.get(storeId)) as {
        products: { product_id: string; available: number; flash: boolean }[];
      };
      const product = list.products.find((item) => item.product_id === productId);
      if (!product) return reply.code(404).send({ error: "Product not found" });
      if (!product.flash) return { status: "ready" }; // Can be reserved without a pass.
      // Tell people early, so they need not wait for nothing. Units can come back, though.
      if (product.available === 0) return { status: "sold_out" };

      let position = 0;
      try {
        position = await room.visit(userId, storeId, productId);
      } catch (error) {
        // Without Redis we cannot keep a line. Selling goes on, and the limits on reserve
        // still protect inventory.
        request.log.error(error, "Waiting room is down, letting everyone in");
      }
      if (position > 0) {
        return { status: "waiting", position, retry_after: room.secondsUntil(position) };
      }
      const pass = await createPass({ userId, storeId, productId });
      return { status: "ready", pass, expires_in: PASS_SECONDS };
    },
  );
}
