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

  it("PAUSED wins over everything else", () => {
    const r = computeFeedStatus({ ...base, paused: true, updatedAt: unix("2026-12-09T17:59:00Z") }, calendar, at("2026-12-09T18:00:00Z"));
    expect(r.status).toBe("PAUSED");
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
