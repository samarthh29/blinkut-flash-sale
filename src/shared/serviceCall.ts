import { CORRELATION_HEADER, correlationId } from "./correlation.ts";
import { requireEnv } from "./env.ts";

const serviceToken = requireEnv("SERVICE_TOKEN");

// Calls another of our services.
// Every call has a time limit, so a slow service can never make the caller wait forever.
// Throws if the service is down, or gives an answer that is not in "expected".
export async function call(
  method: string,
  url: string,
  expected: number[],
  body?: object,
  timeoutMs = 3000,
): Promise<Response> {
  const id = correlationId();
  const response = await fetch(url, {
    method,
    headers: {
      "x-service-token": serviceToken,
      ...(id && { [CORRELATION_HEADER]: id }), // The other service logs under the same ID.
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!expected.includes(response.status)) {
    throw new Error(`${method} ${url} answered ${response.status}`);
  }
  return response;
}
