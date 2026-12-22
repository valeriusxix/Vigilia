import { describe, expect, it } from "vitest";
import { computeFeedStatus, maxLiveAgeFromGaps } from "../src/status";
import { at, calendar, unix } from "./helpers";

const base = { answer: 18452000000n, paused: false, maxLiveAgeSeconds: 3600 };

describe("feed status state machine", () => {
  it("LIVE: session open and the update is fresh", () => {
    const r = computeFeedStatus({ ...base, updatedAt: unix("2026-12-09T17:50:00Z") }, calendar, at("2026-12-09T18:00:00Z"));
    expect(r.status).toBe("LIVE");
    expect(r.ageSeconds).toBe(600);
    expect(r.nextExpectedLiveAt).toBeNull();
    expect(r.hoursToReopen).toBe(1);
  });

  it("FROZEN: weekend, with the next open on Sunday 20:00 ET", () => {
    const r = computeFeedStatus({ ...base, updatedAt: unix("2026-12-12T00:58:00Z") }, calendar, at("2026-12-12T09:14:03Z"));
    expect(r.status).toBe("FROZEN");
    expect(r.nextExpectedLiveAt?.toISOString()).toBe("2026-12-14T01:00:00.000Z");
    expect(r.hoursToReopen).toBeCloseTo(39.766, 2);
  });

  it("STALE: session open but no update for longer than maxLiveAge", () => {
    const r = computeFeedStatus({ ...base, updatedAt: unix("2026-12-09T10:00:00Z") }, calendar, at("2026-12-09T18:00:00Z"));
    expect(r.status).toBe("STALE");
  });

  it("PAUSED wins over everything else and promises no reopen time", () => {
    const r = computeFeedStatus({ ...base, paused: true, updatedAt: unix("2026-12-09T17:59:00Z") }, calendar, at("2026-12-09T18:00:00Z"));
    expect(r.status).toBe("PAUSED");
    const weekend = computeFeedStatus({ ...base, paused: true, updatedAt: unix("2026-12-12T00:58:00Z") }, calendar, at("2026-12-12T09:14:03Z"));
    expect(weekend.status).toBe("PAUSED");
    expect(weekend.nextExpectedLiveAt).toBeNull();
  });

  it("never calls Friday's price LIVE after the Sunday reopen, until the feed updates", () => {
    const friday = unix("2026-12-12T00:58:00Z");
    const opts = { ...base, maxLiveAgeSeconds: 90720, updatedAt: friday };
    const justAfter = computeFeedStatus(opts, calendar, at("2026-12-14T01:05:00Z")); // Sun 20:05 ET
    expect(justAfter.status).toBe("STALE");
    expect(justAfter.awaitingFirstUpdate).toBe(true);
    expect(justAfter.ageSeconds).toBeGreaterThan(40 * 3600); // the real age is still reported
    expect(computeFeedStatus(opts, calendar, at("2026-12-14T20:00:00Z")).status).toBe("STALE"); // Mon 15:00 ET, still no update
    // The first update after the reopen makes it LIVE.
    const updated = computeFeedStatus({ ...opts, updatedAt: unix("2026-12-14T01:20:00Z") }, calendar, at("2026-12-14T01:30:00Z"));
    expect(updated.status).toBe("LIVE");
    expect(updated.awaitingFirstUpdate).toBe(false);
  });

  it("never calls the pre-holiday price LIVE after a one-day midweek holiday", () => {
    // 2026-11-26 (Thanksgiving, Thu) is a holiday: the Wed 20:00 ET boundary closes, Thu 20:00 ET reopens.
    const wedEvening = unix("2026-11-26T00:50:00Z"); // Wed 19:50 ET
    const opts = { ...base, maxLiveAgeSeconds: 90720, updatedAt: wedEvening };
    const r = computeFeedStatus(opts, calendar, at("2026-11-27T01:30:00Z")); // Thu 20:30 ET, after the reopen
    expect(r.status).toBe("STALE");
    expect(r.awaitingFirstUpdate).toBe(true);
  });

  it("a midweek feed that last updated inside the same open run stays on the age rule", () => {
    const r = computeFeedStatus({ ...base, maxLiveAgeSeconds: 90720, updatedAt: unix("2026-12-08T15:00:00Z") }, calendar, at("2026-12-09T14:00:00Z"));
    expect(r.status).toBe("LIVE");
    expect(r.awaitingFirstUpdate).toBe(false);
  });

  it("a down sequencer makes every feed STALE", () => {
    const r = computeFeedStatus(
      { ...base, sequencerDown: true, updatedAt: unix("2026-12-09T17:59:00Z") },
      calendar,
      at("2026-12-09T18:00:00Z"),
    );
    expect(r.status).toBe("STALE");
    expect(r.sequencerDown).toBe(true);
  });

  it("maxLiveAge is 3x the median gap, clamped", () => {
    const opts = { min: 600, max: 90720, fallback: 90720 };
    expect(maxLiveAgeFromGaps([300, 600, 900], opts)).toBe(1800);
    expect(maxLiveAgeFromGaps([10, 20, 30], opts)).toBe(600);
    expect(maxLiveAgeFromGaps([40000, 50000, 60000], opts)).toBe(90720);
    expect(maxLiveAgeFromGaps([], opts)).toBe(90720);
  });
});
