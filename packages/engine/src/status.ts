import { isSessionOpen, nextSessionOpen, openRunStart } from "./calendar";
import type { Calendar, FeedSnapshot, FeedStatusResult } from "./types";

/**
 * Feed status state machine (AGENT.md 6.3):
 *   paused / corporate action              -> PAUSED
 *   sequencer down                          -> STALE
 *   session closed                          -> FROZEN (expected, markets asleep)
 *   no update since the session reopened    -> STALE  (awaitingFirstUpdate: the price is from
 *                                              before the close, so it is never called LIVE)
 *   age <= maxLiveAge                       -> LIVE
 *   otherwise                               -> STALE  (unexpected, warn loudly)
 *
 * A price is LIVE only once the feed has updated inside the current open run (rule N3).
 * Friday's value read after Sunday's reopen, or the last value before a one-day holiday read
 * after it, is the old close: it stays STALE, with awaitingFirstUpdate set so the flag can say
 * why, until the first new update lands.
 */
export function computeFeedStatus(input: FeedSnapshot, calendar: Calendar, now: Date): FeedStatusResult {
  const nowSec = Math.floor(now.getTime() / 1000);
  const ageSeconds = Math.max(0, nowSec - input.updatedAt);
  const sessionOpen = isSessionOpen(now, calendar);
  const next = sessionOpen ? null : nextSessionOpen(now, calendar);
  const sequencerDown = input.sequencerDown === true;
  const runStart = sessionOpen ? openRunStart(now, calendar) : null;
  const awaitingFirstUpdate = runStart !== null && input.updatedAt < Math.floor(runStart.getTime() / 1000);

  let status: FeedStatusResult["status"];
  if (input.paused) status = "PAUSED";
  else if (sequencerDown) status = "STALE";
  else if (!sessionOpen) status = "FROZEN";
  else if (awaitingFirstUpdate) status = "STALE";
  else if (ageSeconds <= input.maxLiveAgeSeconds) status = "LIVE";
  else status = "STALE";

  // When LIVE (or open but stale) the read covers the next hour (AGENT.md 6.4 step 4).
  const hoursToReopen = next ? Math.max(1 / 60, (next.getTime() - now.getTime()) / 3_600_000) : 1;

  return {
    status,
    ageSeconds,
    sessionOpen,
    // A paused feed has no known resume time, so no reopen time is promised for it.
    nextExpectedLiveAt: status === "LIVE" || status === "PAUSED" ? null : next,
    hoursToReopen,
    sequencerDown,
    awaitingFirstUpdate: !input.paused && !sequencerDown && awaitingFirstUpdate,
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
