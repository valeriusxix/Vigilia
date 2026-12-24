// Who is paying for what, from the moment a payment passes the check to the moment it is final.
//
// x402 checks a signed payment, runs the handler, and collects the money last. Until it collects,
// the same signed payment passes the check again, so without a record here one payment could run
// (and bill) the paid work many times. This desk keeps that record in SQLite and is driven by
// x402's own lifecycle hooks (see x402.ts):
//
//   check passed   -> claim()          one running request per payer, two tries per payment
//   handler failed -> release()        counts the failed try
//   collecting     -> settling()       from here the money may move
//   collected      -> settled()        books the call and queues the ledger entry, before the answer is sent
//   not collected  -> settleFailed()   either certainly not charged, or not known yet
//
// "Not known yet" (a timeout, a restart) is resolved by reconcile(), which asks the USDC contract
// whether the signed authorization was used.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { ROUTES, type RouteName } from "@vigilia/shared";
import type { Logger } from "pino";
import { recordCall, transaction, type Db } from "./db";
import { safeError } from "./safeError";

/** Failed tries allowed on one signed payment. */
export const MAX_TRIES_PER_PAYMENT = 2;
/** Advisories written for a payer in the last hour that were never paid for, before that payer has to wait. */
export const MAX_UNPAID_ADVISORIES_PER_HOUR = 3;
/** A claim whose request vanished (a crash) stops blocking its payer after this long. */
const CLAIM_TTL_MS = 5 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RECONCILE_MS = 60_000;
/** After a payment expires, wait this long before calling it unpaid, so a late block still counts. */
const EXPIRY_GRACE_MS = 2 * 60_000;
const KEEP_CLOSED_MS = 7 * DAY;
/**
 * The 402 asks for a payment valid for two minutes. One signed to last much longer could come back
 * after its record is gone, and an unanswered one could never be called expired, so it is refused.
 */
const MAX_VALIDITY_MS = HOUR;

/** What the x402 hooks and the route handler share about one request. */
export interface CallContext {
  requestId: string;
  route: RouteName;
  payer?: string;
  paymentKey?: string;
  /** Set when claim() turned the request away. */
  refusal?: Refusal;
  /** How far collecting got. "unknown": the money may have moved. */
  outcome?: "settled" | "not_charged" | "unknown";
}
export const callContext = new AsyncLocalStorage<CallContext>();

export interface Refusal {
  status: number;
  code: string;
  message: string;
}

export interface SignedPayment {
  key: string;
  payer: string | null;
  nonce: string | null;
  validBefore: number | null;
}

/** Reads USDC's own record of a signed payment (EIP-3009). */
export interface PaymentChain {
  /** True once the authorization has been used, i.e. the money moved. */
  authorizationUsed(asset: string, payer: string, nonce: string): Promise<boolean>;
  /** The transaction that used it, when it can be found. */
  findTransaction(asset: string, payer: string, nonce: string): Promise<string | null>;
}

const lower = (v: unknown): string | null => (typeof v === "string" && v ? v.toLowerCase() : null);

/**
 * Names a signed payment by what was authorised (payer and nonce), never by the header or the
 * signature: both can be written in more than one way for the same payment.
 */
export function describePayment(network: string, payload: unknown): SignedPayment {
  const p = (payload ?? {}) as { authorization?: Record<string, unknown>; permit2Authorization?: Record<string, unknown> };
  const auth = p.authorization ?? p.permit2Authorization;
  const payer = lower(auth?.from);
  const nonce = lower(auth?.nonce) ?? (auth?.nonce !== undefined ? String(auth.nonce) : null);
  const expiry = Number(auth?.validBefore ?? auth?.deadline);
  const validBefore = Number.isFinite(expiry) && expiry > 0 ? expiry : null;
  if (payer && nonce) return { key: `${network}:${payer}:${nonce}`, payer, nonce: p.authorization ? nonce : null, validBefore };
  const { signature: _s, ...rest } = p as Record<string, unknown>;
  return { key: `${network}:sha256:${createHash("sha256").update(JSON.stringify(rest)).digest("hex")}`, payer, nonce: null, validBefore };
}

interface PaymentRow {
  payment_key: string;
  request_id: string;
  route: RouteName;
  payer: string | null;
  nonce: string | null;
  asset: string | null;
  network: string;
  amount_atomic: string | null;
  valid_before: number | null;
  state: "working" | "settling" | "settled" | "failed" | "unknown" | "void";
  tries: number;
  updated_at: number;
}

export interface DeskOptions {
  log: Logger;
  ownWallets: Set<string>;
  /** Claude calls allowed in any 24 hours, for everyone together and for one payer. */
  advisoryDailyLimit: number;
  advisoryDailyLimitPerPayer: number;
  chain?: PaymentChain | null;
  /** Called after a payment is booked, so the attester can pick the new entry up. */
  onSettled?: () => void;
  now?: () => number;
}

export class PaymentDesk {
  private timer: NodeJS.Timeout | null = null;
  private reconciling = false;
  private lastAlertAt = 0;

  constructor(
    private readonly db: Db,
    private readonly opts: DeskOptions,
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  // ---------- one payment, one piece of work ----------

  /** Reserve this payment for this request, or say why not. Runs after the payment check passed. */
  claim(ctx: CallContext, p: SignedPayment & { asset: string; network: string; amount: string }): Refusal | null {
    const now = this.now();
    const refusal = transaction(this.db, () => {
      const row = this.db.prepare(`SELECT * FROM payments WHERE payment_key = ?`).get(p.key) as unknown as PaymentRow | undefined;
      if (row && ["settling", "settled", "unknown"].includes(row.state)) {
        return refuse(409, "PAYMENT_ALREADY_USED", "This payment was already used for a check. Fetch that answer with its answer key, or sign a new payment for a new one.");
      }
      // Covered by the wallet check below too, but that one needs a known payer.
      if (row?.state === "working" && row.updated_at > now - CLAIM_TTL_MS) {
        return refuse(409, "PAYER_BUSY", "A check on this payment is still running. This one was not charged. Wait for the first to finish, then try again.");
      }
      if (row && row.tries >= MAX_TRIES_PER_PAYMENT) {
        return refuse(429, "PAYMENT_RETRY_LIMIT", "Two checks on this payment have failed, so it can't be tried again. Nothing was charged. Sign a new payment to go on.");
      }
      if (p.validBefore !== null && p.validBefore * 1000 > now + MAX_VALIDITY_MS) {
        return refuse(400, "PAYMENT_VALID_TOO_LONG", "This payment is signed to stay valid for more than an hour. Nothing was charged. Sign one that expires within the time the 402 asks for.");
      }
      if (p.payer) {
        const busy = this.db
          .prepare(`SELECT 1 FROM payments WHERE payer = ? AND state IN ('working','settling') AND updated_at > ? LIMIT 1`)
          .get(p.payer, now - CLAIM_TTL_MS);
        if (busy) return refuse(409, "PAYER_BUSY", "Another check from this wallet is still running. This one was not charged. Wait for the first to finish, then try again.");
        if (ctx.route === "advise") {
          const { n: unpaid } = this.db
            .prepare(`SELECT COUNT(*) AS n FROM advisor_calls WHERE payer = ? AND state <> 'paid' AND created_at > ?`)
            .get(p.payer, now - HOUR) as { n: number };
          if (unpaid >= MAX_UNPAID_ADVISORIES_PER_HOUR)
            return refuse(429, "ADVISORY_RETRY_LIMIT", "Several advisories for this wallet failed in the last hour. This one was not charged. Try again in an hour; risk checks still work.");
          const { n: today } = this.db.prepare(`SELECT COUNT(*) AS n FROM advisor_calls WHERE payer = ? AND created_at > ?`).get(p.payer, now - DAY) as { n: number };
          if (today >= this.opts.advisoryDailyLimitPerPayer)
            return refuse(429, "ADVISORY_DAILY_LIMIT", "This wallet has reached the daily number of advisories. This one was not charged. Risk checks still work.");
        }
      }
      this.db
        .prepare(
          `INSERT INTO payments (payment_key, request_id, route, payer, nonce, asset, network, amount_atomic, valid_before, state, tries, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'working', 0, ?, ?)
           ON CONFLICT(payment_key) DO UPDATE SET request_id = excluded.request_id, route = excluded.route, state = 'working', updated_at = excluded.updated_at`,
        )
        .run(p.key, ctx.requestId, ctx.route, p.payer, p.nonce, p.asset.toLowerCase(), p.network, p.amount, p.validBefore, now, now);
      return null;
    });
    if (refusal) {
      ctx.refusal = refusal;
      this.opts.log.warn({ requestId: ctx.requestId, route: ctx.route, code: refusal.code }, "paid request refused after its payment check");
      return refusal;
    }
    ctx.paymentKey = p.key;
    ctx.payer = p.payer ?? undefined;
    return null;
  }

  /** The desk itself broke: turn the request away rather than run paid work with no record of it. */
  claimFailed(ctx: CallContext | undefined, err: unknown): void {
    this.opts.log.error({ requestId: ctx?.requestId, err: safeError(err) }, "could not record a payment; request refused");
    if (ctx) ctx.refusal = refuse(503, "PAYMENTS_UNAVAILABLE", "This check could not be started right now. You were not charged.");
  }

  /** The handler failed before any money could move: count the try and let the payer go on. */
  release(ctx: CallContext): void {
    if (!ctx.paymentKey) return; // this request never held the claim
    this.db
      .prepare(`UPDATE payments SET state = 'failed', tries = tries + 1, updated_at = ? WHERE payment_key = ? AND request_id = ? AND state IN ('working','settling')`)
      .run(this.now(), ctx.paymentKey, ctx.requestId);
    this.dropAnswer(ctx.requestId);
    ctx.outcome = "not_charged";
    this.checkUnpaidShare();
  }

  /** About to collect: from here on a silent failure means "not known", not "not charged". */
  settling(ctx: CallContext): void {
    if (ctx.paymentKey) this.setState(ctx.paymentKey, "settling");
  }

  /** Collected. Books the call and queues the ledger entry in one step, before the answer goes out. */
  settled(ctx: CallContext, tx: string | null, amount: string | null): void {
    ctx.outcome = "settled";
    if (!ctx.paymentKey) return;
    try {
      this.finalize(ctx.paymentKey, tx, amount);
    } catch (err) {
      // The caller still gets the answer. The payment stays "settling", so reconcile() books it later.
      this.opts.log.error({ alert: "payment_not_booked", requestId: ctx.requestId, tx, err: safeError(err) }, "a collected payment could not be booked yet");
    }
  }

  settleFailed(ctx: CallContext, certain: boolean, reason: unknown): void {
    ctx.outcome = certain ? "not_charged" : "unknown";
    if (!ctx.paymentKey) return;
    this.opts.log.error({ requestId: ctx.requestId, route: ctx.route, reason: safeError(reason), charged: certain ? "no" : "unknown" }, "payment was not collected");
    if (certain) {
      this.db.prepare(`UPDATE payments SET state = 'failed', tries = tries + 1, updated_at = ? WHERE payment_key = ?`).run(this.now(), ctx.paymentKey);
      this.dropAnswer(ctx.requestId);
    } else {
      this.setState(ctx.paymentKey, "unknown");
    }
    this.checkUnpaidShare();
  }

  private setState(key: string, state: PaymentRow["state"]): void {
    this.db.prepare(`UPDATE payments SET state = ?, updated_at = ? WHERE payment_key = ?`).run(state, this.now(), key);
  }

  /** An answer nobody paid for is not kept. */
  private dropAnswer(requestId: string): void {
    this.db.prepare(`DELETE FROM attestations WHERE request_id = ? AND state = 'unsettled'`).run(requestId);
  }

  private finalize(key: string, tx: string | null, amount: string | null): void {
    transaction(this.db, () => {
      const row = this.db.prepare(`SELECT * FROM payments WHERE payment_key = ?`).get(key) as unknown as PaymentRow | undefined;
      if (!row || row.state === "settled") return;
      const now = this.now();
      this.db.prepare(`UPDATE payments SET state = 'settled', settlement = ?, updated_at = ? WHERE payment_key = ?`).run(tx, now, key);
      const answer = this.db.prepare(`SELECT token FROM attestations WHERE request_id = ?`).get(row.request_id) as { token: string } | undefined;
      recordCall(this.db, {
        requestId: row.request_id,
        route: row.route,
        token: answer?.token ?? null,
        payer: row.payer,
        amountUsd: ROUTES[row.route].priceUsd,
        amountAtomic: amount ?? row.amount_atomic,
        network: row.network,
        settlement: tx,
        isOwn: row.payer ? this.opts.ownWallets.has(row.payer) : false,
        createdAt: now,
      });
      this.db.prepare(`UPDATE attestations SET state = 'pending' WHERE request_id = ? AND state = 'unsettled'`).run(row.request_id);
      this.db.prepare(`UPDATE advisor_calls SET state = 'paid' WHERE request_id = ?`).run(row.request_id);
      if (!answer) this.opts.log.error({ alert: "paid_without_answer", requestId: row.request_id }, "a payment was collected but its answer is not stored");
    });
    this.opts.onSettled?.();
  }

  // ---------- the Claude bill ----------

  /** Claude calls left today for everyone together. */
  advisoriesLeft(): number {
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM advisor_calls WHERE created_at > ?`).get(this.now() - DAY) as { n: number };
    return Math.max(0, this.opts.advisoryDailyLimit - n);
  }

  /** Take one from today's allowance before Claude is called. False when none is left. */
  reserveAdvisory(requestId: string, payer: string | null): boolean {
    return transaction(this.db, () => {
      if (this.advisoriesLeft() === 0) {
        this.opts.log.error({ alert: "advisory_daily_limit", limit: this.opts.advisoryDailyLimit }, "today's advisories are used up; /v1/advise answers 503 until the count drops");
        return false;
      }
      this.db.prepare(`INSERT OR IGNORE INTO advisor_calls (request_id, payer, state, created_at) VALUES (?, ?, 'unpaid', ?)`).run(requestId, payer, this.now());
      return true;
    });
  }

  /** Many payments that pass the check and are never collected is what misuse, or a broken feed, looks like. */
  private checkUnpaidShare(): void {
    const now = this.now();
    if (now - this.lastAlertAt < HOUR) return;
    const { bad, good } = this.db
      .prepare(`SELECT COALESCE(SUM(state IN ('failed','unknown','void')), 0) AS bad, COALESCE(SUM(state = 'settled'), 0) AS good FROM payments WHERE updated_at > ?`)
      .get(now - HOUR) as { bad: number; good: number };
    if (bad >= 5 && bad > good) {
      this.lastAlertAt = now;
      this.opts.log.error({ alert: "payments_not_collected", lastHour: { notCollected: bad, collected: good } }, "more payments passed the check than were collected");
    }
  }

  // ---------- payments whose fate is not known ----------

  start(): void {
    if (this.timer) return;
    this.recoverAfterRestart();
    this.timer = setInterval(() => void this.reconcile(), RECONCILE_MS);
    this.timer.unref();
    void this.reconcile();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Requests that were running when the process stopped: before collecting nothing was charged, after it we ask the chain. */
  recoverAfterRestart(): void {
    const now = this.now();
    const rows = this.db.prepare(`SELECT * FROM payments WHERE state = 'working'`).all() as unknown as PaymentRow[];
    for (const r of rows) {
      this.db.prepare(`UPDATE payments SET state = 'failed', tries = tries + 1, updated_at = ? WHERE payment_key = ?`).run(now, r.payment_key);
      this.dropAnswer(r.request_id);
    }
    this.db.prepare(`UPDATE payments SET state = 'unknown', updated_at = ? WHERE state = 'settling'`).run(now);
    this.db.prepare(`DELETE FROM payments WHERE state IN ('failed','void') AND updated_at < ?`).run(now - KEEP_CLOSED_MS);
  }

  async reconcile(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const now = this.now();
      const rows = this.db
        .prepare(`SELECT * FROM payments WHERE state = 'unknown' OR (state = 'settling' AND updated_at < ?) ORDER BY updated_at LIMIT 20`)
        .all(now - CLAIM_TTL_MS) as unknown as PaymentRow[];
      for (const r of rows) await this.reconcileOne(r, now);
    } finally {
      this.reconciling = false;
    }
  }

  private async reconcileOne(r: PaymentRow, now: number): Promise<void> {
    const { log, chain } = this.opts;
    if (!chain || !r.payer || !r.nonce || !r.asset) return;
    try {
      if (await chain.authorizationUsed(r.asset, r.payer, r.nonce)) {
        const tx = await chain.findTransaction(r.asset, r.payer, r.nonce).catch(() => null);
        this.finalize(r.payment_key, tx, null);
        log.info({ requestId: r.request_id, tx }, "a payment of unknown fate turned out to be collected; its answer is available");
      } else if (now > (r.valid_before === null ? r.updated_at + HOUR : r.valid_before * 1000) + EXPIRY_GRACE_MS) {
        this.setState(r.payment_key, "void");
        this.dropAnswer(r.request_id);
        log.info({ requestId: r.request_id }, "a payment of unknown fate expired unused; nothing was charged");
      }
    } catch (err) {
      log.warn({ requestId: r.request_id, err: safeError(err) }, "could not check a payment onchain; will try again");
    }
  }
}

const refuse = (status: number, code: string, message: string): Refusal => ({ status, code, message });
