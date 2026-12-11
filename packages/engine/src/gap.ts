import { round } from "./decimal";
import type { BandConfig, FeedStatusResult, GapRisk, RiskBand, VolResult } from "./types";

export const DEFAULT_BAND_CONFIG: BandConfig = { kappa: 1.0, low: 0.03, moderate: 0.07, high: 0.12 };

const ORDER: RiskBand[] = ["UNKNOWN", "LOW", "MODERATE", "HIGH", "SEVERE"];
const atLeast = (band: RiskBand, floor: RiskBand): RiskBand => (ORDER.indexOf(band) >= ORDER.indexOf(floor) ? band : floor);

export function bandFor(move95: number, cfg: BandConfig): RiskBand {
  if (move95 < cfg.low) return "LOW";
  if (move95 < cfg.moderate) return "MODERATE";
  if (move95 < cfg.high) return "HIGH";
  return "SEVERE";
}

/**
 * sigmaGap = sigmaHourly × sqrt(hoursToReopen × kappa); move95 = 1.96 × sigmaGap.
 * STALE or PAUSED feeds are at least HIGH (AGENT.md N4, 6.4).
 */
export function computeGapRisk(vol: VolResult, status: FeedStatusResult, cfg: BandConfig = DEFAULT_BAND_CONFIG): GapRisk {
  const hours = status.hoursToReopen;
  let sigmaGap: number | null = null;
  let move95: number | null = null;
  let band: RiskBand = "UNKNOWN";

  if (vol.sigmaHourly !== null) {
    sigmaGap = vol.sigmaHourly * Math.sqrt(hours * cfg.kappa);
    move95 = 1.96 * sigmaGap;
    band = bandFor(move95, cfg);
  }
  if (status.status === "STALE" || status.status === "PAUSED") band = atLeast(band, "HIGH");

  return {
    sigmaHourly: vol.sigmaHourly === null ? null : round(vol.sigmaHourly, 6),
    hoursToReopen: round(hours, 2),
    kappa: cfg.kappa,
    sigmaGap: sigmaGap === null ? null : round(sigmaGap, 6),
    move95,
    move95Pct: move95 === null ? null : round(move95 * 100, 2),
    band,
    observedGapSigma: vol.observedGapSigma === null ? null : round(vol.observedGapSigma, 6),
  };
}
