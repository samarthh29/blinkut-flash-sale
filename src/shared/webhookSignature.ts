import { createHmac, timingSafeEqual } from "node:crypto";
import { requireEnv } from "./env.ts";

const secret = requireEnv("PAYMENT_WEBHOOK_SECRET");
const MAX_AGE_SECONDS = 300;

const nowSeconds = () => Math.floor(Date.now() / 1000);

// HMAC mixes the secret into a hash of "<t>.<raw body>". Without the secret,
// nobody can make a matching value for a changed body or a changed time.
const hmac = (t: string, rawBody: Buffer) =>
  createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();

// Makes the X-Signature header: t=<unix seconds>,v1=<hex HMAC>
export function signWebhook(rawBody: string, t = nowSeconds()): string {
  return `t=${t},v1=${hmac(String(t), Buffer.from(rawBody)).toString("hex")}`;
}

// Checks the header against the exact bytes received. Parsing the JSON and writing it out
// again could change spaces or key order, and then the signature would not match.
// The time is signed too, so an old captured webhook cannot be sent again later.
export function isValidSignature(header: string | string[] | undefined, rawBody: Buffer): boolean {
  if (typeof header !== "string") return false;
  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec(header.trim());
  if (!match) return false;

  const [, t, signature] = match;
  if (Math.abs(nowSeconds() - Number(t)) > MAX_AGE_SECONDS) return false;
  return timingSafeEqual(Buffer.from(signature!, "hex"), hmac(t!, rawBody));
}
