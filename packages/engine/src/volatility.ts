import { isSessionOpen, sameOpenRun } from "./calendar";
import type { Calendar, Round, VolConfig, VolResult } from "./types";

export const DEFAULT_VOL_CONFIG: VolConfig = { lookbackDays: 7, maxRounds: 1000, minInSessionPairs: 20, minGapPairs: 4 };

/**
 * Hourly volatility from feed round history (AGENT.md 6.4):
 *   sigmaHourly = sqrt( Σ r² / Σ Δt_hours ) over in-session pairs, r = ln(p_i / p_{i-1}).
 * Never invents a volatility: too little history returns null with a warning.
 */
export function computeVolatility(rounds: Round[], calendar: Calendar, now: Date, cfg: VolConfig = DEFAULT_VOL_CONFIG): VolResult {
  const nowSec = Math.floor(now.getTime() / 1000);
  const oldest = nowSec - cfg.lookbackDays * 86400;

  const clean = rounds
    .filter((r) => r.answer > 0n && r.updatedAt > 0 && r.updatedAt <= nowSec && r.updatedAt >= oldest)
    .sort((a, b) => a.updatedAt - b.updatedAt);
  // Duplicate timestamps add no information; keep the latest round for each.
  const byTime = new Map<number, Round>();
  for (const r of clean) byTime.set(r.updatedAt, r);
  const series = [...byTime.values()].slice(-cfg.maxRounds);

  let sumR2 = 0;
  let sumHours = 0;
  let inSessionPairs = 0;
  const gapReturns: number[] = [];

  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1]!;
    const b = series[i]!;
    const r = Math.log(Number(b.answer) / Number(a.answer));
    const dtHours = (b.updatedAt - a.updatedAt) / 3600;
    const ta = new Date(a.updatedAt * 1000);
    const tb = new Date(b.updatedAt * 1000);
    if (isSessionOpen(ta, calendar) && sameOpenRun(ta, tb, calendar)) {
      sumR2 += r * r;
      sumHours += dtHours;
      inSessionPairs++;
    } else {
      gapReturns.push(r);
    }
  }

  const warnings: string[] = [];
  let sigmaHourly: number | null = null;
  if (inSessionPairs < cfg.minInSessionPairs || sumHours <= 0) {
    warnings.push(
      `Only ${inSessionPairs} in-session price updates in the last ${cfg.lookbackDays} days; need ${cfg.minInSessionPairs} to estimate volatility.`,
    );
  } else {
    sigmaHourly = Math.sqrt(sumR2 / sumHours);
  }

  let observedGapSigma: number | null = null;
  if (gapReturns.length >= cfg.minGapPairs) {
    const mean = gapReturns.reduce((s, x) => s + x, 0) / gapReturns.length;
    const variance = gapReturns.reduce((s, x) => s + (x - mean) ** 2, 0) / (gapReturns.length - 1);
    observedGapSigma = Math.sqrt(variance);
  }

  return { sigmaHourly, inSessionPairs, gapPairs: gapReturns.length, observedGapSigma, warnings };
}
