import { jwtVerify, SignJWT } from "jose";
import { requireEnv } from "./env.ts";

export const PASS_SECONDS = 120;

const secret = new TextEncoder().encode(requireEnv("AUTH_SECRET"));
const AUDIENCE = "waiting-room"; // Login tokens do not have this, so they never work as a pass.

interface Turn {
  userId: string;
  storeId: string;
  productId: string;
}

// A pass says "it is this user's turn for this product at this store". It is signed, so
// inventory can check it without asking the waiting room. It has no subject ("sub"), so it
// never works as a login token either.
export function createPass({ userId, storeId, productId }: Turn): Promise<string> {
  return new SignJWT({ user: userId, store: storeId, product: productId })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(AUDIENCE)
    .setExpirationTime(`${PASS_SECONDS}s`)
    .sign(secret);
}

export async function isValidPass(pass: unknown, turn: Turn): Promise<boolean> {
  if (typeof pass !== "string") return false;
  try {
    const { payload } = await jwtVerify(pass, secret, { algorithms: ["HS256"], audience: AUDIENCE });
    return (
      payload.user === turn.userId &&
      payload.store === turn.storeId &&
      payload.product === turn.productId
    );
  } catch {
    return false; // Changed or expired.
  }
}
