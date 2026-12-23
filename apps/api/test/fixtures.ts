import { Writable } from "node:stream";
import type { Round } from "@vigilia/engine";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import { pino, type Logger } from "pino";
import type request from "supertest";
import type { Advisor } from "../src/advise/claude";
import type { AppDeps } from "../src/app";
import { loadCalendar } from "../src/config";
import { openDb } from "../src/db";
import { PaymentDesk, type DeskOptions } from "../src/payments";
import type { PaymentOptions } from "../src/x402";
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
    checksMissed: [],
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

type Settle = FacilitatorClient["settle"];
export type FakeFacilitator = FacilitatorClient & { settled: number; verified: number };

/** A facilitator that approves everything and counts settlements, so N9 can be checked. */
export function fakeFacilitator(over: { payer?: string; settle?: Settle } = {}): FakeFacilitator {
  return {
    settled: 0,
    verified: 0,
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }], extensions: [], signers: {} };
    },
    async verify(payload) {
      this.verified++;
      const from = (payload.payload as { authorization?: { from?: string } }).authorization?.from;
      return { isValid: true, payer: over.payer ?? from ?? PAYER };
    },
    async settle(payload, reqs) {
      this.settled++;
      if (over.settle) return over.settle(payload, reqs);
      const from = (payload.payload as { authorization?: { from?: string } }).authorization?.from;
      return { success: true, payer: from ?? PAYER, transaction: `0x${"ab".repeat(32)}`, network: reqs.network, amount: reqs.amount };
    },
  } as FakeFacilitator;
}

let nonces = 0;
/** A fresh 32-byte nonce for each signed payment. */
export const newNonce = () => `0x${(++nonces).toString(16).padStart(64, "0")}`;

/** Turn a 402 into a paid retry header, the way a client would. Each call signs a new payment unless told otherwise. */
export function payFor(res: request.Response, o: { nonce?: string; from?: string; signature?: string; validBefore?: number } = {}): string {
  const required = decodePaymentRequiredHeader(res.headers["payment-required"] as string);
  const accepted = required.accepts[0]!;
  return encodePaymentSignatureHeader({
    x402Version: 2,
    accepted,
    resource: required.resource,
    payload: {
      signature: o.signature ?? `0x${"11".repeat(65)}`,
      authorization: {
        from: o.from ?? PAYER,
        to: accepted.payTo,
        value: accepted.amount,
        validAfter: "0",
        validBefore: String(o.validBefore ?? Math.floor(Date.now() / 1000) + accepted.maxTimeoutSeconds),
        nonce: o.nonce ?? newNonce(),
      },
    },
  } as never);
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

/** A logger whose lines can be read back. */
export function captureLog(): { log: Logger; lines: Record<string, unknown>[]; text: () => string } {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
      done();
    },
  });
  return { log: pino({ level: "debug" }, stream), lines, text: () => JSON.stringify(lines) };
}

export const paidBy = (facilitator: FacilitatorClient): PaymentOptions => ({ network: "eip155:84532", payTo: PAY_TO, facilitator, syncOnStart: true });

export function baseDeps(over: Partial<AppDeps> = {}, desk: Partial<DeskOptions> = {}): AppDeps {
  const db = over.db ?? openDb(":memory:");
  const log = over.log ?? pino({ level: "silent" });
  return {
    market: fakeMarket(),
    calendar: loadCalendar(),
    db,
    attester: { nudge() {}, async balanceEth() { return null; }, enabled: false, backlog: () => 0 },
    advisor: okAdvisor,
    payment: null,
    desk: new PaymentDesk(db, { log, ownWallets: new Set(), advisoryDailyLimit: 100, advisoryDailyLimitPerPayer: 20, ...desk }),
    log,
    network: "eip155:84532",
    ledgerAddress: null,
    corsOrigins: ["http://localhost:5173"],
    version: "test",
    now: () => NOW,
    ...over,
  };
}
