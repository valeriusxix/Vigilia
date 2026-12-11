// The market clock and the week fraction both come from the same calendar file the API uses,
// so the terminator arc on the sphere is data, not decoration (AGENT.md 7.1).
import { isSessionOpen, nextSessionOpen, openRunEnd, weekFraction, type Calendar } from "@vigilia/engine";
import calendarFile from "../../../../config/market-calendar.json";

export const calendar: Calendar = {
  timezone: calendarFile.timezone,
  sessionBoundary: calendarFile.sessionBoundary,
  holidays: Array.isArray(calendarFile.holidays) ? (calendarFile.holidays as string[]) : (Object.values(calendarFile.holidays) as string[][]).flat(),
};

export type MarketClock = {
  open: boolean;
  /** When the current open run ends, or when the next one starts. */
  at: Date | null;
  weekFraction: number;
};

export function marketClock(now: Date): MarketClock {
  const open = isSessionOpen(now, calendar);
  return { open, at: open ? openRunEnd(now, calendar) : nextSessionOpen(now, calendar), weekFraction: weekFraction(now, calendar) };
}

/** Fractions of the week (Sunday 00:00 ET = 0) where the feed session is open, for the sphere. */
export function openWindows(now: Date): [number, number][] {
  // Walk the current week in 30-minute steps; cheap and exact enough for a ring.
  const p = weekFraction(now, calendar);
  const weekStart = now.getTime() - p * 7 * 86400_000;
  const out: [number, number][] = [];
  let start: number | null = null;
  const steps = 7 * 48;
  for (let i = 0; i <= steps; i++) {
    const t = new Date(weekStart + i * 1800_000);
    const open = i < steps && isSessionOpen(t, calendar);
    if (open && start === null) start = i / steps;
    if (!open && start !== null) {
      out.push([start, i / steps]);
      start = null;
    }
  }
  return out;
}
