import { requireEnv } from "./env.ts";

// Signs and checks login tokens and waiting room passes. Built once, when the service starts.
// Given the plain secret, the library would build a new key for every request.
export const signingKey = await crypto.subtle.importKey(
  "raw",
  new TextEncoder().encode(requireEnv("AUTH_SECRET")),
  { name: "HMAC", hash: "SHA-256" },
  false, // Nobody can read the secret back out of the key.
  ["sign", "verify"],
);
