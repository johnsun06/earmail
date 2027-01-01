/** Interpret a wall-clock date/time in a named IANA time zone. */

function zoneOffsetMs(utcMillis: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(new Date(utcMillis));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || "0");
  let hour = get("hour");
  if (hour === 24) hour = 0;
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
  return asUtc - utcMillis;
}

/** Convert YYYY-MM-DD + HH:MM in `timeZone` to a UTC ISO string. */
export function zonedWallTimeToIso(date: string, time: string, timeZone: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const t = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!m || !t) throw new Error("Use date as YYYY-MM-DD and time as HH:MM");
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(t[1]);
  const minute = Number(t[2]);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offset1 = zoneOffsetMs(utcGuess, timeZone);
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0) - offset1;
  const offset2 = zoneOffsetMs(utc, timeZone);
  if (offset2 !== offset1) {
    utc = Date.UTC(year, month - 1, day, hour, minute, 0) - offset2;
  }
  const out = new Date(utc);
  if (Number.isNaN(out.getTime())) throw new Error("Could not read that date and time");
  return out.toISOString();
}

/** Format a UTC ISO timestamp as date + time fields in `timeZone`. */
export function isoToZonedParts(iso: string, timeZone: string): { date: string; time: string } {
  const d = new Date(iso);
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour12: false,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = dtf.formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  let hour = get("hour");
  if (hour === "24") hour = "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${hour.padStart(2, "0")}:${get("minute")}` };
}

export const COMMON_TIME_ZONES = [
  "Asia/Shanghai",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "America/Denver",
  "Europe/London",
  "Europe/Paris",
  "UTC",
  "Asia/Hong_Kong",
  "Asia/Tokyo",
  "Australia/Sydney",
];
