import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BandConfig, Calendar } from "@vigilia/engine";

const here = dirname(fileURLToPath(import.meta.url));
const configDir = resolve(here, "../../../config");

export interface LivenessConfig {
  defaultMaxLiveAgeSeconds: number;
  minSeconds: number;
  maxSeconds: number;
  maxLiveAgeSeconds: Record<string, number>;
}

export interface MarketCalendarFile extends Calendar {
  liveness: LivenessConfig;
  risk: BandConfig;
}

export interface FeedEntry {
  ticker: string;
  token: `0x${string}`;
  feed: `0x${string}`;
  source?: string;
}

export interface FeedsFile {
  chainId: number;
  sequencerUptimeFeed: `0x${string}` | null;
  feeds: FeedEntry[];
}

function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(configDir, name), "utf8")) as T;
}

export function loadCalendar(): MarketCalendarFile {
  const raw = readJson<MarketCalendarFile & { holidays: Record<string, string[]> | string[] }>("market-calendar.json");
  // The file groups holidays by year; the engine wants one flat list.
  const holidays: string[] = Array.isArray(raw.holidays) ? raw.holidays : (Object.values(raw.holidays) as string[][]).flat();
  return { ...raw, holidays };
}

export function loadFeeds(): FeedsFile {
  const raw = readJson<FeedsFile>("feeds.base-mainnet.json");
  return {
    chainId: raw.chainId,
    sequencerUptimeFeed: raw.sequencerUptimeFeed,
    feeds: raw.feeds.map((f) => ({ ...f, token: f.token.toLowerCase() as `0x${string}`, feed: f.feed.toLowerCase() as `0x${string}` })),
  };
}

/**
 * The last day the holiday list can vouch for: Dec 31 of the latest year it names. Past that,
 * every exchange holiday would be read as a trading day, so a weekday holiday would show STALE.
 */
export function calendarCoversThrough(cal: Pick<MarketCalendarFile, "holidays">): Date | null {
  const years = cal.holidays.map((d) => Number(d.slice(0, 4))).filter((y) => Number.isFinite(y));
  if (years.length === 0) return null;
  return new Date(Date.UTC(Math.max(...years), 11, 31, 23, 59, 59));
}
