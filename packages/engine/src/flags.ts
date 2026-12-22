import type { Flag, FeedStatusResult, GapRisk, PositionRisk } from "./types";

export interface FlagContext {
  status: FeedStatusResult;
  gap: GapRisk;
  position?: PositionRisk;
  multiplierChangeScheduled?: boolean;
  lowHistory: boolean;
  /** Pre-formatted for the visitor, e.g. "Sunday 20:00 ET". */
  reopenLabel?: string;
  /**
   * When volatility is unknown, a position closer to liquidation than this fraction is still
   * flagged (unknown gap risk is not low gap risk). Defaults to 0.12, the HIGH band threshold.
   */
  unknownVolNearFraction?: number;
}

/** Flags in a fixed order: feed state first, then data quality, then position. */
export function computeFlags(ctx: FlagContext): Flag[] {
  const flags: Flag[] = [];
  const s = ctx.status;

  if (s.sequencerDown) {
    flags.push({
      code: "SEQUENCER_DOWN",
      text: "Base's sequencer uptime feed reports it is down or came back less than an hour ago. Every price is treated as stale.",
    });
  }
  if (s.status === "FROZEN") {
    const when = ctx.reopenLabel ? ` until ${ctx.reopenLabel}` : " until markets reopen";
    flags.push({
      code: "FEED_FROZEN",
      text: `US markets are closed. This is the last reference price and it will not update${when}, while the token can still trade on Base.`,
    });
  } else if (s.status === "STALE" && !s.sequencerDown && s.awaitingFirstUpdate) {
    flags.push({
      code: "FEED_STALE",
      text: "Markets have reopened but the feed has not updated since. This is the last price from before the close, so do not treat it as tradable yet.",
    });
  } else if (s.status === "STALE" && !s.sequencerDown) {
    flags.push({
      code: "FEED_STALE",
      text: `Markets should be open but the feed has not updated for ${Math.round(s.ageSeconds / 60)} minutes. Do not treat this price as tradable.`,
    });
  } else if (s.status === "PAUSED") {
    flags.push({ code: "FEED_PAUSED", text: "This token or its price feed is paused, likely for a corporate action. Do not use this price." });
  }
  if (ctx.multiplierChangeScheduled) {
    flags.push({ code: "MULTIPLIER_CHANGE_SCHEDULED", text: "A change to this token's share multiplier is scheduled. Share math will shift when it lands." });
  }
  if (ctx.lowHistory) {
    flags.push({ code: "LOW_HISTORY", text: "Too little recent price history to estimate volatility. Gap risk is unknown, not low." });
  }
  const p = ctx.position;
  if (p?.liquidatableNow) {
    flags.push({
      code: "LIQUIDATABLE_NOW",
      text: "At the last feed price this position is at or past its liquidation price. It can be liquidated now.",
    });
  } else if (p && p.distancePct !== undefined) {
    const distance = p.distancePct / 100;
    if (ctx.gap.move95 !== null) {
      if (distance < 2 * ctx.gap.move95) {
        flags.push({
          code: "NEAR_LIQUIDATION",
          text: `The liquidation price is ${p.distancePct}% away, inside twice the 95% move expected ${s.sessionOpen ? "over the next hour" : "before the reopen"}.`,
        });
      }
    } else if (distance < (ctx.unknownVolNearFraction ?? 0.12)) {
      flags.push({
        code: "NEAR_LIQUIDATION",
        text: `The liquidation price is ${p.distancePct}% away, and there is too little price history to say how far the price could move.`,
      });
    }
  }
  return flags;
}
