import type { Round } from "@vigilia/engine";
import type { FacilitatorClient } from "@x402/core/server";
import { pino } from "pino";
import type { Advisor } from "../src/advise/claude";
import type { AppDeps } from "../src/app";
import { loadCalendar } from "../src/config";
import { openDb } from "../src/db";
import { UnknownTokenError, type MarketData, type MarketSnapshot, type TokenInfo } from "../src/market";

export const TOKEN = "0x1111111111111111111111111111111111111111" as const;
export const PAYER = "0x2222222222222222222222222222222222222222" as const;
export const PAY_TO = "0x3333333333333333333333333333333333333333" as const;

/** Wednesday 9 Dec 2026, 15:00 UTC = 10:00 ET, market open. */
export const NOW = new Date("2026-12-09T15:00:00Z");
/** Saturday 12 Dec 2026, 15:00 UTC, market closed. */
export const WEEKEND = new Date("2026-12-12T15:00:00Z");

const token: TokenInfo = { address: TOKEN, ticker: "TSLA", name: "Tesla (tokenized)", feed: "0x4444444444444444444444444444444444444444" };

/** Hourly rounds for the last 10 days, a small deterministic wobble around $400. */
export function rounds(nowSec: number): Round[] {
  const out: Round[] = [];
  for (let i = 240; i >= 1; i--) {
    const t = nowSec - i * 3600;
    const price = 400 + 6 * Math.sin(i / 5) + 2 * Math.cos(i / 2);
    out.push({ roundId: BigInt(1000 - i), answer: BigInt(Math.round(price * 1e8)), updatedAt: t });
  }
  return out;
}

export function fakeMarket(opts: { at: Date; failWith?: Error } = { at: NOW }): MarketData & { calls: number } {
  const nowSec = Math.floor(opts.at.getTime() / 1000);
  const rs = rounds(nowSec);
  const last = rs[rs.length - 1]!;
  const latest: Omit<MarketSnapshot, "rounds"> = {
    token,
    roundId: last.roundId,
    answer: last.answer,
    decimals: 8,
    updatedAt: last.updatedAt,
    multiplierWad: 10n ** 18n,
    multiplierChangeScheduled: false,
    paused: false,
    sequencerDown: false,
    maxLiveAgeSeconds: 90720,
  };
  return {
    calls: 0,
    async listTokens() {
      return [token];
    },
    async latest(addr) {
      if (addr.toLowerCase() !== TOKEN) throw new UnknownTokenError(`Unknown token ${addr}`);
      return latest;
    },
    async snapshot(addr) {
      this.calls++;
      if (opts.failWith) throw opts.failWith;
      if (addr.toLowerCase() !== TOKEN) throw new UnknownTokenError(`Unknown token ${addr}`);
      return { ...latest, rounds: rs };
    },
    async health() {
      return { feedsReachable: true };
    },
  };
}

/** A facilitator that approves everything and counts settlements, so N9 can be checked. */
export function fakeFacilitator(): FacilitatorClient & { settled: number; verified: number } {
  return {
    settled: 0,
    verified: 0,
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }], extensions: [], signers: {} };
    },
    async verify() {
      this.verified++;
      return { isValid: true, payer: PAYER };
    },
    async settle(_payload, reqs) {
      this.settled++;
      return { success: true, payer: PAYER, transaction: `0x${"ab".repeat(32)}`, network: reqs.network, amount: reqs.amount };
    },
  } as FacilitatorClient & { settled: number; verified: number };
}

export const okAdvisor: Advisor = {
  async advise() {
    return {
      headline: "Price is live; a gap is not the risk right now",
      summary: "The feed updated within the last hour and the market is open.",
      watchItems: ["Friday close", "Debt against this position"],
      whatWouldChangeThis: "A weekend close with debt near the liquidation line.",
      model: "claude-opus-5-5",
    };
  },
};

export function baseDeps(over: Partial<AppDeps> = {}): AppDeps {
  return {
    market: fakeMarket(),
    calendar: loadCalendar(),
    db: openDb(":memory:"),
    attester: { nudge() {}, async balanceEth() { return null; }, enabled: false },
    advisor: okAdvisor,
    payment: null,
    log: pino({ level: "silent" }),
    network: "eip155:84532",
    ledgerAddress: null,
    ownWallets: new Set(),
    corsOrigins: ["http://localhost:5173"],
    version: "test",
    now: () => NOW,
    ...over,
  };
}
