import { SignJWT } from "jose";
import { requireEnv } from "./env.ts";

const secret = new TextEncoder().encode(requireEnv("AUTH_SECRET"));

// The token contains the user's ID and a signature made with our secret.
// Any service can check it without a database lookup.
export function createToken(userId: string): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret);
}
