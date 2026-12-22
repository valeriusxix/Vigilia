import { describe, expect, it } from "vitest";
import { computeVolatility } from "../src/volatility";
import { bandFor, computeGapRisk, DEFAULT_BAND_CONFIG } from "../src/gap";
import { computePositionRisk } from "../src/position";
import { computeFlags } from "../src/flags";
import type { FeedStatusResult, Round, VolResult } from "../src/types";
import { at, calendar, unix } from "./helpers";

/** Hourly rounds on Tue-Wed Dec 8-9 2026 (open session), alternating +1% / -1%. */
function zigzagRounds(n: number, startIso = "2026-12-08T14:00:00Z"): Round[] {
  const rounds: Round[] = [];
  let p = 10_000_000_000n;
  const t0 = unix(startIso);
  for (let i = 0; i < n; i++) {
    rounds.push({ roundId: BigInt(i + 1), answer: p, updatedAt: t0 + i * 3600 });
    p = i % 2 === 0 ? (p * 101n) / 100n : (p * 100n) / 101n;
  }
  return rounds;
}

const live: FeedStatusResult = { status: "LIVE", ageSeconds: 60, sessionOpen: true, nextExpectedLiveAt: null, hoursToReopen: 1, sequencerDown: false, awaitingFirstUpdate: false };

describe("volatility", () => {
  it("estimates hourly sigma from in-session pairs", () => {
    const v = computeVolatility(zigzagRounds(30), calendar, at("2026-12-09T22:00:00Z"));
    expect(v.inSessionPairs).toBe(29);
    expect(v.sigmaHourly).toBeCloseTo(Math.log(1.01), 4);
    expect(v.warnings).toHaveLength(0);
  });

  it("never invents a volatility from too little history", () => {
    const v = computeVolatility(zigzagRounds(5), calendar, at("2026-12-09T22:00:00Z"));
    expect(v.sigmaHourly).toBeNull();
    expect(v.warnings[0]).toMatch(/need 20/);
  });

  it("puts pairs that span the weekend in the gap bucket", () => {
    const rounds: Round[] = [
      ...zigzagRounds(25, "2026-12-10T10:00:00Z"),
      { roundId: 100n, answer: 10_300_000_000n, updatedAt: unix("2026-12-14T02:00:00Z") },
    ];
    const v = computeVolatility(rounds, calendar, at("2026-12-14T03:00:00Z"));
    expect(v.gapPairs).toBe(1);
    expect(v.observedGapSigma).toBeNull(); // fewer than 4 gap pairs
  });

  it("ignores bad rounds", () => {
    const rounds = [...zigzagRounds(25), { roundId: 999n, answer: 0n, updatedAt: unix("2026-12-09T20:00:00Z") }];
    const v = computeVolatility(rounds, calendar, at("2026-12-09T22:00:00Z"));
    expect(v.inSessionPairs).toBe(24);
  });
});

describe("gap risk", () => {
  const vol = (s: number | null): VolResult => ({ sigmaHourly: s, inSessionPairs: 30, gapPairs: 0, observedGapSigma: null, warnings: [] });

  it("bands match the thresholds", () => {
    expect(bandFor(0.0299, DEFAULT_BAND_CONFIG)).toBe("LOW");
    expect(bandFor(0.03, DEFAULT_BAND_CONFIG)).toBe("MODERATE");
    expect(bandFor(0.07, DEFAULT_BAND_CONFIG)).toBe("HIGH");
    expect(bandFor(0.12, DEFAULT_BAND_CONFIG)).toBe("SEVERE");
  });

  it("scales sigma by the hours to reopen (the AGENT.md example)", () => {
    const frozen: FeedStatusResult = { ...live, status: "FROZEN", sessionOpen: false, hoursToReopen: 39.77 };
    const g = computeGapRisk(vol(0.0041), frozen);
    expect(g.sigmaGap).toBeCloseTo(0.0041 * Math.sqrt(39.77), 6);
    expect(g.move95Pct).toBe(5.07);
    expect(g.band).toBe("MODERATE");
  });

  it("STALE or PAUSED is at least HIGH, even with low volatility or none", () => {
    expect(computeGapRisk(vol(0.001), { ...live, status: "STALE" }).band).toBe("HIGH");
    expect(computeGapRisk(vol(null), { ...live, status: "PAUSED" }).band).toBe("HIGH");
    expect(computeGapRisk(vol(0.2), { ...live, status: "STALE" }).band).toBe("SEVERE");
  });

  it("unknown volatility gives an UNKNOWN band, not LOW", () => {
    expect(computeGapRisk(vol(null), live).band).toBe("UNKNOWN");
  });
});

describe("position risk", () => {
  const quote = { answer: 18452000000n, decimals: 8, multiplierWad: 10n ** 18n };
  const frozenGap = computeGapRisk(
    { sigmaHourly: 0.0041, inSessionPairs: 30, gapPairs: 0, observedGapSigma: null, warnings: [] },
    { ...live, status: "FROZEN", sessionOpen: false, hoursToReopen: 39.77 },
  );

  it("values the position and computes liquidation numbers", () => {
    const r = computePositionRisk(
      { amountTokens: "50", entryPrice: "150", debtUsd: "4982.04", liquidationLtv: "0.8", borrowAprPct: "8.5" },
      quote,
      frozenGap,
    );
    expect(r.valueUsd).toBe("9226.00");
    expect(r.shares).toBe("50");
    expect(r.pnlUsd).toBe("1726.00");
    expect(r.ltv).toBeCloseTo(0.54, 4);
    expect(r.liquidationPrice).toBe("124.55");
    expect(r.distancePct).toBe(32.5);
    expect(r.breachProbability).toBe(0);
    expect(r.carryToReopenUsd).toBe("1.92");
    expect(r.liquidatableNow).toBe(false);
  });

  it("breach probability uses a lognormal move before the reopen", () => {
    const q = { answer: 10_000_000_000n, decimals: 8, multiplierWad: 10n ** 18n }; // $100
    const gap = { ...frozenGap, sigmaGap: 0.05, move95: 0.098 };
    const r = computePositionRisk({ amountTokens: "10", debtUsd: "760", liquidationLtv: "0.8" }, q, gap); // liq = $95
    expect(r.liquidationPrice).toBe("95.00");
    expect(r.breachProbability).toBe(0.152);
  });

  it("flags a position that is already liquidatable and skips the probability", () => {
    const r = computePositionRisk({ amountTokens: "10", debtUsd: "2000", liquidationLtv: "0.8" }, quote, frozenGap);
    expect(r.liquidatableNow).toBe(true);
    expect(r.breachProbability).toBeNull();
  });

  it("shares follow the multiplier", () => {
    const q = { ...quote, multiplierWad: 1_050_000_000_000_000_000n };
    expect(computePositionRisk({ amountTokens: "50" }, q, frozenGap).shares).toBe("52.5");
  });

  it("gives a 95% drawdown when there is no debt", () => {
    const r = computePositionRisk({ amountTokens: "50" }, quote, frozenGap);
    expect(Number(r.drawdown95Usd)).toBeCloseTo(9226 * (1 - Math.exp(-(frozenGap.move95 ?? 0))), 1);
  });
});

describe("flags", () => {
  const gap = { sigmaHourly: 0.01, hoursToReopen: 40, kappa: 1, sigmaGap: 0.063, move95: 0.124, move95Pct: 12.4, band: "SEVERE" as const, observedGapSigma: null };
  const frozen = { ...live, status: "FROZEN" as const, sessionOpen: false };

  it("flags a frozen feed and a position near liquidation", () => {
    const flags = computeFlags({
      status: frozen,
      gap,
      position: { valueUsd: "1", shares: "1", distancePct: 10, liquidatableNow: false },
      lowHistory: false,
      reopenLabel: "Sunday 20:00 ET",
    });
    expect(flags.map((f) => f.code)).toEqual(["FEED_FROZEN", "NEAR_LIQUIDATION"]);
    expect(flags[0]!.text).toContain("Sunday 20:00 ET");
  });

  it("flags a position that can be liquidated now", () => {
    const flags = computeFlags({ status: frozen, gap, position: { valueUsd: "1", shares: "1", distancePct: -5, liquidatableNow: true }, lowHistory: false });
    expect(flags.map((f) => f.code)).toEqual(["FEED_FROZEN", "LIQUIDATABLE_NOW"]);
  });

  it("still flags a close liquidation price when volatility is unknown", () => {
    const unknown = { ...gap, sigmaHourly: null, sigmaGap: null, move95: null, move95Pct: null, band: "UNKNOWN" as const };
    const near = computeFlags({ status: live, gap: unknown, position: { valueUsd: "1", shares: "1", distancePct: 0.5, liquidatableNow: false }, lowHistory: true });
    expect(near.map((f) => f.code)).toEqual(["LOW_HISTORY", "NEAR_LIQUIDATION"]);
    const far = computeFlags({ status: live, gap: unknown, position: { valueUsd: "1", shares: "1", distancePct: 40, liquidatableNow: false }, lowHistory: true });
    expect(far.map((f) => f.code)).toEqual(["LOW_HISTORY"]);
  });
});
