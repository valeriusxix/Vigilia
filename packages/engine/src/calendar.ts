import type { Calendar } from "./types";

/**
 * Market-session model (AGENT.md 6.3).
 *
 * Chainlink's tokenized-equity feeds run 24/5. We model that as one feed session per US
 * trading day D, running from (D-1) at the session boundary to D at the session boundary,
 * in the calendar's time zone. With the default boundary of 20:00 ET this gives
 * "Sunday 20:00 ET to Friday 20:00 ET", and a full-day holiday closes the session that
 * would have ended at 20:00 ET on that day. This is an assumption to be confirmed by
 * scripts/calibrate-heartbeat.ts against real feed history.
 *
 * On an early-close day (the day after Thanksgiving, Christmas Eve) the session ends when late
 * trading ends that day (17:00 ET), not at the boundary.
 */

interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(tz, f);
  }
  return f;
}

export function localParts(date: Date, tz: string): LocalParts {
  const parts = formatter(tz).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** Offset of `tz` from UTC at instant `date`, in milliseconds. */
function offsetMs(date: Date, tz: string): number {
  const p = localParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Converts a wall-clock time in `tz` to a UTC instant. */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let t = guess - offsetMs(new Date(guess), tz);
  t = guess - offsetMs(new Date(t), tz);
  return new Date(t);
}

/** "YYYY-MM-DD" for a civil date. */
export function ymd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDays(year: number, month: number, day: number, n: number): [number, number, number] {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

function parseTime(value: string, what: string): [number, number] {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) throw new Error(`bad ${what} "${value}"`);
  return [Number(m[1]), Number(m[2])];
}

const parseBoundary = (cal: Calendar) => parseTime(cal.sessionBoundary, "sessionBoundary");

/** The local time trading day D closes early, or null on an ordinary day. */
function earlyClose(year: number, month: number, day: number, cal: Calendar): [number, number] | null {
  const date = ymd(year, month, day);
  const t = cal.earlyCloses?.[date];
  return t === undefined ? null : parseTime(t, `early close for ${date}`);
}

/** Is civil date (in the calendar's zone) a US trading day? */
export function isTradingDay(year: number, month: number, day: number, cal: Calendar): boolean {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 Sun .. 6 Sat
  if (dow === 0 || dow === 6) return false;
  return !cal.holidays.includes(ymd(year, month, day));
}

/** The trading day whose feed session covers `now` (whether or not it is a real trading day). */
export function sessionDayFor(now: Date, cal: Calendar): [number, number, number] {
  const p = localParts(now, cal.timezone);
  const [bh, bm] = parseBoundary(cal);
  const pastBoundary = p.hour > bh || (p.hour === bh && p.minute >= bm);
  return pastBoundary ? addDays(p.year, p.month, p.day, 1) : [p.year, p.month, p.day];
}

export function isSessionOpen(now: Date, cal: Calendar): boolean {
  const [y, m, d] = sessionDayFor(now, cal);
  if (!isTradingDay(y, m, d, cal)) return false;
  return earlyClose(y, m, d, cal) === null || now.getTime() < sessionCloseTime(y, m, d, cal).getTime();
}

/** UTC instant at which trading day D's feed session opens: (D-1) at the boundary. */
export function sessionOpenTime(year: number, month: number, day: number, cal: Calendar): Date {
  const [bh, bm] = parseBoundary(cal);
  const [py, pm, pd] = addDays(year, month, day, -1);
  return zonedToUtc(py, pm, pd, bh, bm, cal.timezone);
}

/** UTC instant at which trading day D's feed session closes: D at the boundary, or at its early close. */
export function sessionCloseTime(year: number, month: number, day: number, cal: Calendar): Date {
  const [bh, bm] = earlyClose(year, month, day, cal) ?? parseBoundary(cal);
  return zonedToUtc(year, month, day, bh, bm, cal.timezone);
}

/** Next session open strictly after `now`, or null if the session is open now. */
export function nextSessionOpen(now: Date, cal: Calendar): Date | null {
  if (isSessionOpen(now, cal)) return null;
  let [y, m, d] = sessionDayFor(now, cal);
  for (let i = 0; i < 30; i++) {
    [y, m, d] = addDays(y, m, d, 1);
    if (isTradingDay(y, m, d, cal)) return sessionOpenTime(y, m, d, cal);
  }
  throw new Error("no trading day within 30 days; check the calendar");
}

/**
 * End of the contiguous open run containing `now` (back-to-back trading days join up),
 * or null if the session is closed now.
 */
export function openRunEnd(now: Date, cal: Calendar): Date | null {
  if (!isSessionOpen(now, cal)) return null;
  let [y, m, d] = sessionDayFor(now, cal);
  for (let i = 0; i < 30; i++) {
    const [ny, nm, nd] = addDays(y, m, d, 1);
    if (earlyClose(y, m, d, cal) || !isTradingDay(ny, nm, nd, cal)) return sessionCloseTime(y, m, d, cal);
    [y, m, d] = [ny, nm, nd];
  }
  throw new Error("open run longer than 30 days; check the calendar");
}

/**
 * Start of the contiguous open run containing `now` (back-to-back trading days join up),
 * or null if the session is closed now.
 */
export function openRunStart(now: Date, cal: Calendar): Date | null {
  if (!isSessionOpen(now, cal)) return null;
  let [y, m, d] = sessionDayFor(now, cal);
  for (let i = 0; i < 30; i++) {
    const [py, pm, pd] = addDays(y, m, d, -1);
    if (!isTradingDay(py, pm, pd, cal) || earlyClose(py, pm, pd, cal)) return sessionOpenTime(y, m, d, cal);
    [y, m, d] = [py, pm, pd];
  }
  throw new Error("open run longer than 30 days; check the calendar");
}

/** True if no closed time lies between a and b (a <= b) and both are inside an open session. */
export function sameOpenRun(a: Date, b: Date, cal: Calendar): boolean {
  const end = openRunEnd(a, cal);
  if (end === null) return false;
  return b.getTime() < end.getTime() && isSessionOpen(b, cal);
}
