// Engine types. The engine is pure: no network, no clock. `now` is always passed in.

export type FeedStatus = "LIVE" | "FROZEN" | "STALE" | "PAUSED";
export type RiskBand = "UNKNOWN" | "LOW" | "MODERATE" | "HIGH" | "SEVERE";
export type FlagCode =
  | "FEED_FROZEN"
  | "FEED_STALE"
  | "FEED_PAUSED"
  | "MULTIPLIER_CHANGE_SCHEDULED"
  | "LOW_HISTORY"
  | "NEAR_LIQUIDATION"
  | "LIQUIDATABLE_NOW"
  | "SEQUENCER_DOWN";

export interface Flag {
  code: FlagCode;
  text: string;
}

/** config/market-calendar.json */
export interface Calendar {
  timezone: string; // IANA, e.g. "America/New_York"
  /** Local wall time where one trading day's feed session ends and the next one starts, "HH:MM". */
  sessionBoundary: string;
  /** Full-day US market holidays, "YYYY-MM-DD" in the calendar's time zone. */
  holidays: string[];
  /**
   * Days whose session ends before the usual boundary: date -> local close, "HH:MM". Nothing trades
   * between that time and the next session, so the price is FROZEN from then on.
   */
  earlyCloses?: Record<string, string>;
}

export interface FeedSnapshot {
  answer: bigint; // Chainlink answer, 8 decimals
  updatedAt: number; // unix seconds
  decimals?: number; // defaults to 8
  paused: boolean; // token paused in the Base API, or feed frozen for a corporate action
  sequencerDown?: boolean;
  maxLiveAgeSeconds: number;
}

export interface FeedStatusResult {
  status: FeedStatus;
  /** Seconds since the feed's last update. */
  ageSeconds: number;
  sessionOpen: boolean;
  /** Next session open, null when LIVE, when the session is open now, or when PAUSED (no known resume time). */
  nextExpectedLiveAt: Date | null;
  hoursToReopen: number;
  sequencerDown: boolean;
  /** Session open, but the feed has not updated since it reopened: the price is the old close. */
  awaitingFirstUpdate: boolean;
}

export interface Round {
  roundId: bigint;
  answer: bigint;
  updatedAt: number; // unix seconds
}

export interface VolConfig {
  lookbackDays: number; // 7
  maxRounds: number; // 1000
  minInSessionPairs: number; // 20
  minGapPairs: number; // 4
}

export interface VolResult {
  sigmaHourly: number | null;
  inSessionPairs: number;
  gapPairs: number;
  observedGapSigma: number | null;
  warnings: string[];
}

export interface BandConfig {
  kappa: number; // 1.0
  low: number; // 0.03
  moderate: number; // 0.07
  high: number; // 0.12
}

export interface GapRisk {
  sigmaHourly: number | null;
  hoursToReopen: number;
  kappa: number;
  sigmaGap: number | null;
  move95: number | null; // fraction
  move95Pct: number | null;
  band: RiskBand;
  observedGapSigma: number | null;
}

export interface Quote {
  answer: bigint; // 8 decimals
  decimals: number;
  multiplierWad: bigint; // WAD-scaled
}

export interface PositionInput {
  amountTokens: string;
  entryPrice?: string;
  debtUsd?: string;
  liquidationLtv?: string;
  borrowAprPct?: string;
}

export interface PositionRisk {
  valueUsd: string;
  shares: string;
  pnlUsd?: string;
  ltv?: number;
  liquidationPrice?: string;
  distancePct?: number;
  breachProbability?: number | null;
  carryToReopenUsd?: string;
  drawdown95Usd?: string;
  liquidatableNow: boolean;
}
