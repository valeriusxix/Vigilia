// Turns market snapshots into API responses with the pure engine. No I/O here.
import {
  assertFinite,
  computeFeedStatus,
  computeFlags,
  computeGapRisk,
  computePositionRisk,
  computeVolatility,
  DEFAULT_VOL_CONFIG,
  multiplierString,
  priceString,
  sharePriceString,
  type FeedStatusResult,
  type GapRisk,
  type Quote,
} from "@vigilia/engine";
import { DISCLAIMER, PRODUCT_NAME, type FeedBlock, type PositionInput, type QuoteResponse, type RiskResponse, type StockListItem } from "@vigilia/shared";
import { newSalt } from "./answers";
import type { MarketCalendarFile } from "./config";
import type { MarketSnapshot, TokenInfo } from "./market";

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** "Sunday 20:00 ET" for flag text, in the calendar's own time zone. */
export function reopenLabel(d: Date | null, tz: string): string | undefined {
  if (!d) return undefined;
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${fmt.format(d).replace(",", "")} ${zoneLabel(d, tz)}`;
}

/** "ET" for New York (EST and EDT both read as ET), otherwise the zone's own short name. */
function zoneLabel(d: Date, tz: string): string {
  if (tz === "America/New_York") return "ET";
  const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName");
  return part?.value ?? tz;
}

function feedBlock(s: Omit<MarketSnapshot, "rounds">, status: FeedStatusResult): FeedBlock {
  const q: Quote = { answer: s.answer, decimals: s.decimals, multiplierWad: s.multiplierWad };
  return {
    status: status.status,
    answer: s.answer.toString(),
    price: priceString(q),
    updatedAt: iso(new Date(s.updatedAt * 1000)),
    ageSeconds: status.ageSeconds,
    nextExpectedLiveAt: status.nextExpectedLiveAt ? iso(status.nextExpectedLiveAt) : null,
  };
}

const publicGap = (g: GapRisk) => ({
  sigmaHourly: g.sigmaHourly,
  hoursToReopen: g.hoursToReopen,
  kappa: g.kappa,
  sigmaGap: g.sigmaGap,
  move95Pct: g.move95Pct,
  band: g.band,
  observedGapSigma: g.observedGapSigma,
});

export function stockItem(s: Omit<MarketSnapshot, "rounds">, cal: MarketCalendarFile, now: Date): StockListItem {
  const status = computeFeedStatus({ ...s, maxLiveAgeSeconds: s.maxLiveAgeSeconds }, cal, now);
  return {
    address: s.token.address,
    ticker: s.token.ticker,
    name: s.token.name,
    multiplier: multiplierString(s.multiplierWad),
    feed: feedBlock(s, status),
    ...(s.checksMissed.length ? { warnings: s.checksMissed } : {}),
  };
}

export const stockItemWithoutFeed = (t: TokenInfo): StockListItem => ({ address: t.address, ticker: t.ticker, name: t.name, multiplier: "", feed: null });

interface Built {
  status: FeedStatusResult;
  gap: GapRisk;
  quote: Quote;
  lowHistory: boolean;
  base: Omit<QuoteResponse, "flags" | "attestation">;
}

function buildBase(requestId: string, s: MarketSnapshot, cal: MarketCalendarFile, now: Date): Built {
  const status = computeFeedStatus(s, cal, now);
  const vol = computeVolatility(s.rounds, cal, now, DEFAULT_VOL_CONFIG);
  const gap = computeGapRisk(vol, status, cal.risk);
  const quote: Quote = { answer: s.answer, decimals: s.decimals, multiplierWad: s.multiplierWad };
  return {
    status,
    gap,
    quote,
    lowHistory: vol.sigmaHourly === null,
    base: {
      requestId,
      salt: newSalt(),
      product: PRODUCT_NAME,
      asOf: iso(now),
      token: { address: s.token.address, ticker: s.token.ticker, name: s.token.name },
      feed: feedBlock(s, status),
      multiplier: multiplierString(s.multiplierWad),
      sharePrice: sharePriceString(quote),
      gapRisk: publicGap(gap),
      warnings: [...s.checksMissed, ...vol.warnings],
      disclaimer: DISCLAIMER,
    },
  };
}

export function buildQuote(requestId: string, s: MarketSnapshot, cal: MarketCalendarFile, now: Date): QuoteResponse {
  const b = buildBase(requestId, s, cal, now);
  const flags = computeFlags({
    status: b.status,
    gap: b.gap,
    multiplierChangeScheduled: s.multiplierChangeScheduled,
    lowHistory: b.lowHistory,
    reopenLabel: reopenLabel(b.status.nextExpectedLiveAt, cal.timezone),
  });
  const { warnings, disclaimer, ...head } = b.base;
  const out = { ...head, flags, warnings, disclaimer };
  assertFinite({ feed: out.feed, sharePrice: out.sharePrice, gapRisk: out.gapRisk });
  return out;
}

export function buildRisk(requestId: string, s: MarketSnapshot, pos: PositionInput, cal: MarketCalendarFile, now: Date): RiskResponse {
  const b = buildBase(requestId, s, cal, now);
  const position = computePositionRisk(pos, b.quote, b.gap);
  const flags = computeFlags({
    status: b.status,
    gap: b.gap,
    position,
    multiplierChangeScheduled: s.multiplierChangeScheduled,
    lowHistory: b.lowHistory,
    reopenLabel: reopenLabel(b.status.nextExpectedLiveAt, cal.timezone),
  });
  // Field order follows AGENT.md 9.1 so the JSON reads top-down.
  const { warnings, disclaimer, ...head } = b.base;
  const out = { ...head, position, flags, warnings, disclaimer };
  // Checked here, before the advisory is bought and before anything is hashed or charged for.
  assertFinite({ feed: out.feed, sharePrice: out.sharePrice, gapRisk: out.gapRisk, position: out.position });
  return out;
}
