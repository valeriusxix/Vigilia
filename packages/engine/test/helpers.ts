import calendarJson from "../../../config/market-calendar.json";
import type { Calendar } from "../src/types";

export const calendar: Calendar = {
  timezone: calendarJson.timezone,
  sessionBoundary: calendarJson.sessionBoundary,
  holidays: calendarJson.holidays,
  earlyCloses: calendarJson.earlyCloses,
};

export const at = (iso: string) => new Date(iso);
export const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
