// Reads a required setting, and stops the program at startup if it is missing.
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

// Reads an optional number, and stops the program at startup if it makes no sense.
export function numberEnv(name: string, fallback: number, max = Infinity): number {
  const text = process.env[name];
  const value = text ? Number(text) : fallback;
  if (Number.isNaN(value) || value < 0 || value > max) {
    throw new Error(`Invalid number in environment variable ${name}: ${text}`);
  }
  return value;
}
