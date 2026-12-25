import { createHash, timingSafeEqual } from "node:crypto";
import { requireEnv } from "./env.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest();
const expected = sha256(requireEnv("SERVICE_TOKEN"));

// Checks the X-Service-Token header, which only our own services know.
// timingSafeEqual takes the same time for any wrong value, so response times leak nothing.
// It needs inputs of equal length, which is why both sides are hashed first.
export function isFromOurServices(header: string | string[] | undefined): boolean {
  return typeof header === "string" && timingSafeEqual(sha256(header), expected);
}
