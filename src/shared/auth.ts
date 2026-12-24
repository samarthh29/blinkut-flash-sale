import { jwtVerify, SignJWT } from "jose";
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

// Takes the "Authorization: Bearer <token>" header and returns the user's ID,
// or null if the token is missing, changed or expired.
export async function readUserId(header: string | undefined): Promise<string | null> {
  if (!header?.startsWith("Bearer ")) return null;
  try {
    const { payload } = await jwtVerify(header.slice("Bearer ".length), secret, {
      algorithms: ["HS256"],
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}
