// The market clock comes from the same calendar file the API uses (AGENT.md 7.1).
import { isSessionOpen, nextSessionOpen, openRunEnd, type Calendar } from "@vigilia/engine";
import calendarFile from "../../../../config/market-calendar.json";

export const calendar: Calendar = {
  timezone: calendarFile.timezone,
  sessionBoundary: calendarFile.sessionBoundary,
  holidays: Array.isArray(calendarFile.holidays) ? (calendarFile.holidays as string[]) : (Object.values(calendarFile.holidays) as string[][]).flat(),
  earlyCloses: calendarFile.earlyCloses,
};

export type MarketClock = {
  open: boolean;
  /** When the current open run ends, or when the next one starts. */
  at: Date | null;
};

export function marketClock(now: Date): MarketClock {
  const open = isSessionOpen(now, calendar);
  return { open, at: open ? openRunEnd(now, calendar) : nextSessionOpen(now, calendar) };
}
