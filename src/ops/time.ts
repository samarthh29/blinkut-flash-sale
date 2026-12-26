const INDIA_MS = 5.5 * 60 * 60_000; // India is 5:30 ahead of UTC, all year.

// "2026-12-26 20:03:10", in India time.
export function indiaTime(date: Date): string {
  return new Date(date.getTime() + INDIA_MS).toISOString().slice(0, 19).replace("T", " ");
}

// Reads what a person or an AI would write: "20:03" means the last time it was 20:03 in India.
// A full date and time is India time too, unless it says otherwise ("Z" or "+02:00").
export function parseTime(text: string, now = new Date()): Date {
  const input = text.trim();
  let time: Date;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(input)) {
    const today = indiaTime(now).slice(0, 10);
    time = new Date(`${today}T${input.padStart(input.length + (input.indexOf(":") === 1 ? 1 : 0), "0")}+05:30`);
    if (time > now) time = new Date(time.getTime() - 24 * 60 * 60_000);
  } else {
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(input);
    time = new Date(hasZone ? input : `${input.replace(" ", "T")}+05:30`);
  }
  if (Number.isNaN(time.getTime())) {
    throw new Error(`Cannot read the time "${text}". Use 20:03 or 2026-12-26 20:03.`);
  }
  return time;
}
