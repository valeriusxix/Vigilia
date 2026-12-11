import { isSessionOpen, nextSessionOpen } from "./calendar";
import type { Calendar, FeedSnapshot, FeedStatusResult } from "./types";

/**
 * Feed status state machine (AGENT.md 6.3):
 *   paused / corporate action              -> PAUSED
 *   sequencer down                          -> STALE
 *   session closed                          -> FROZEN (expected, markets asleep)
 *   age <= maxLiveAge                       -> LIVE
 *   otherwise                               -> STALE  (unexpected, warn loudly)
 */
export function computeFeedStatus(input: FeedSnapshot, calendar: Calendar, now: Date): FeedStatusResult {
  const nowSec = Math.floor(now.getTime() / 1000);
  const ageSeconds = Math.max(0, nowSec - input.updatedAt);
  const sessionOpen = isSessionOpen(now, calendar);
  const next = sessionOpen ? null : nextSessionOpen(now, calendar);
  const sequencerDown = input.sequencerDown === true;

  let status: FeedStatusResult["status"];
  if (input.paused) status = "PAUSED";
  else if (sequencerDown) status = "STALE";
  else if (!sessionOpen) status = "FROZEN";
  else if (ageSeconds <= input.maxLiveAgeSeconds) status = "LIVE";
  else status = "STALE";

  // When LIVE (or open but stale) the read covers the next hour (AGENT.md 6.4 step 4).
  const hoursToReopen = next ? Math.max(1 / 60, (next.getTime() - now.getTime()) / 3_600_000) : 1;

  return {
    status,
    ageSeconds,
    sessionOpen,
    nextExpectedLiveAt: status === "LIVE" ? null : next,
    hoursToReopen,
    sequencerDown,
  };
}

/**
 * maxLiveAge = 3 × median gap between updates during open hours, clamped.
 * AGENT.md said [600, 7200] s, but Base's docs say feeds update on a 0.5% deviation or a
 * 24-hour heartbeat in market hours, so the ceiling comes from config (heartbeat + 5%).
 */
export function maxLiveAgeFromGaps(
  gapsSeconds: number[],
  opts: { min: number; max: number; fallback: number } = { min: 600, max: 90720, fallback: 90720 },
): number {
  if (gapsSeconds.length === 0) return opts.fallback;
  const sorted = [...gapsSeconds].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.min(opts.max, Math.max(opts.min, Math.round(3 * median)));
}
