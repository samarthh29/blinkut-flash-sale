import { createHash, timingSafeEqual } from "node:crypto";
import { requireEnv } from "./env.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest();
const serviceToken = requireEnv("SERVICE_TOKEN");

// Compares a header with a secret. timingSafeEqual takes the same time for any wrong value,
// so response times leak nothing. It needs inputs of equal length, so both are hashed first.
export function isSecret(header: string | string[] | undefined, secret: string): boolean {
  return typeof header === "string" && timingSafeEqual(sha256(header), sha256(secret));
}

// Checks the X-Service-Token header, which only our own services know.
export function isFromOurServices(header: string | string[] | undefined): boolean {
  return isSecret(header, serviceToken);
}
