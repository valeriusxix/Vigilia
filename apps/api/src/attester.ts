// Attestation queue (AGENT.md 8.4). Persisted in SQLite, flushed in batches by a worker.
// It never blocks or delays an API response: routes only enqueue.
import { FEED_STATUSES, KNOWN_LEDGERS, LEDGER_CHAIN_ID, RISK_BANDS, ROUTES, requestIdHash, responseHash, vigiliaLedgerAbi, type RouteName } from "@vigilia/shared";
import { Attribution } from "ox/erc8021";
import type { Logger } from "pino";
import { createPublicClient, createWalletClient, formatEther, http, nonceManager, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { hashAnswerKey } from "./answers";
import type { Db } from "./db";
import { isRevert } from "./chain/feeds";
import { safeError } from "./safeError";

const MAX_BATCH = 20;
const FLUSH_MS = 15_000;
const MAX_ATTEMPTS = 8;
/** A row that used up its attempts is not abandoned: it is tried again this often. */
const FAILED_RETRY_MS = 3_600_000;
/** Base Sepolia makes a block every 2 s; used to find where to start a log search. */
const BLOCK_SECONDS = 2;
const LOG_CHUNK = 2_000n;
const LOG_MAX_CHUNKS = 30;
/** Below this the ledger wallet needs test ETH soon. One batch costs a few millionths. */
export const LOW_BALANCE_WEI = 1_000_000_000_000_000n; // 0.001 ETH
const BALANCE_CHECK_MS = 3_600_000;
/** An entry should be onchain within a minute; an hour late means something needs a look. */
const BACKLOG_AGE_MS = 3_600_000;
const HOUR_MS = 3_600_000;

export interface AttestInput {
  requestId: string;
  route: RouteName;
  body: Record<string, unknown> & { token: { address: string }; feed: { answer: string; updatedAt: string; status: string }; gapRisk: { band: string } };
}

export interface AttestationRef {
  requestId: string;
  responseHash: `0x${string}`;
  status: "pending" | "confirmed" | "failed" | "off";
  chainId: number;
  txHash?: string;
  blockNumber?: number;
  answerKey?: string;
}

/**
 * The reference returned with the response. The hash covers the body without `attestation`, so the
 * answer key in here never reaches the ledger. "off" when nothing is writing to the ledger, so an
 * answer never promises an entry that is not coming.
 */
export function attestationRef(requestId: string, body: Record<string, unknown>, ledgerOn: boolean, answerKey: string): AttestationRef {
  return { requestId, responseHash: responseHash(body), status: ledgerOn ? "pending" : "off", chainId: LEDGER_CHAIN_ID, answerKey };
}

/**
 * Store an answer and its ledger entry. "unsettled" answers wait for their payment: they are not
 * listed, not served and not written to the ledger until the payment desk releases them.
 */
export function enqueue(db: Db, a: AttestInput, opts: { hash: `0x${string}`; answerKey: string; state: "pending" | "unsettled" }): void {
  const b = a.body;
  db.prepare(
    `INSERT INTO attestations
     (request_id, request_id_hash, response_hash, token, feed_updated_at, feed_answer, feed_status, band, route, route_name, body, chain_id, state, answer_key_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    a.requestId,
    requestIdHash(a.requestId),
    opts.hash,
    b.token.address,
    Math.floor(Date.parse(b.feed.updatedAt) / 1000),
    b.feed.answer,
    FEED_STATUSES.indexOf(b.feed.status as (typeof FEED_STATUSES)[number]),
    RISK_BANDS.indexOf(b.gapRisk.band as (typeof RISK_BANDS)[number]),
    ROUTES[a.route].id,
    a.route,
    JSON.stringify(b),
    LEDGER_CHAIN_ID,
    opts.state,
    hashAnswerKey(opts.answerKey),
    Date.now(),
  );
}

interface Row {
  request_id: string;
  request_id_hash: Hex;
  response_hash: Hex;
  token: Hex;
  feed_updated_at: number;
  feed_answer: string;
  feed_status: number;
  band: number;
  route: number;
  route_name: string;
  body: string;
  chain_id: number;
  state: string;
  tx_hash: string | null;
  block_number: number | null;
  attempts: number;
  created_at: number;
  confirmed_at: number | null;
  answer_key_hash: string | null;
  ledger: string | null;
}

/**
 * One record, by request id or by the id's hash (what the ledger and the public list show). The
 * stored answer comes with it only when `answerKey` opens it: positions are the customer's business.
 *
 * Records from before answer keys existed have none. The ones our own test wallets paid for stay
 * open, so the first ledger entries can still be checked end to end; any other stays closed.
 */
export function getAttestation(db: Db, id: string, answerKey?: string) {
  const column = id.startsWith("0x") ? "request_id_hash" : "request_id";
  const r = db.prepare(`SELECT * FROM attestations WHERE ${column} = ? AND state <> 'unsettled'`).get(id.toLowerCase()) as Row | undefined;
  if (!r) return null;
  const opened = r.answer_key_hash === null ? paidByUs(db, r.request_id) : answerKey !== undefined && hashAnswerKey(answerKey) === r.answer_key_hash;
  return opened ? { ...present(r), requestId: r.request_id, response: JSON.parse(r.body) as Record<string, unknown> } : present(r);
}

const paidByUs = (db: Db, requestId: string) => db.prepare(`SELECT 1 FROM calls WHERE request_id = ? AND is_own = 1`).get(requestId) !== undefined;

export type StoredAnswer = { state: "unsettled" } | { state: "ready"; response: Record<string, unknown>; attestation: AttestationRef };

/** The whole answer again, for whoever holds its key: for a connection that dropped after paying. */
export function getAnswer(db: Db, answerKey: string, ledgerOn: boolean): StoredAnswer | null {
  const r = db.prepare(`SELECT * FROM attestations WHERE answer_key_hash = ?`).get(hashAnswerKey(answerKey)) as Row | undefined;
  if (!r) return null;
  if (r.state === "unsettled") return { state: "unsettled" };
  const p = present(r);
  return {
    state: "ready",
    response: JSON.parse(r.body) as Record<string, unknown>,
    attestation: {
      requestId: r.request_id,
      responseHash: r.response_hash,
      status: p.status === "pending" && !ledgerOn ? "off" : p.status,
      chainId: r.chain_id,
      txHash: p.txHash,
      blockNumber: p.blockNumber,
      answerKey,
    },
  };
}

export const answerKeyTaken = (db: Db, answerKey: string): boolean =>
  db.prepare(`SELECT 1 FROM attestations WHERE answer_key_hash = ?`).get(hashAnswerKey(answerKey)) !== undefined;

/** The public list: what the ledger shows anyway, never the request id or the answer. */
export function recentAttestations(db: Db, limit: number) {
  const rows = db.prepare(`SELECT * FROM attestations WHERE state <> 'unsettled' ORDER BY created_at DESC LIMIT ?`).all(limit) as unknown as Row[];
  return rows.map(present);
}

function present(r: Row) {
  const body = JSON.parse(r.body) as { token?: { ticker?: string } };
  const status: "pending" | "confirmed" | "failed" = r.state === "confirmed" || r.state === "failed" ? r.state : "pending";
  return {
    requestIdHash: r.request_id_hash,
    responseHash: r.response_hash,
    route: r.route_name,
    token: r.token,
    ticker: body.token?.ticker ?? null,
    status,
    chainId: r.chain_id,
    ledger: r.ledger ?? (status === "confirmed" ? KNOWN_LEDGERS[0] : null),
    txHash: r.tx_hash ?? undefined,
    blockNumber: r.block_number ?? undefined,
    // To the hour: payments are public, and an exact time would tie a record to the wallet that paid.
    createdAt: new Date(Math.floor(r.created_at / HOUR_MS) * HOUR_MS).toISOString(),
  };
}

export class Attester {
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  private balanceCheckedAt = 0;
  private readonly wallet: WalletClient | null;
  private readonly client: PublicClient;
  private readonly dataSuffix: Hex | undefined;

  constructor(
    private readonly db: Db,
    private readonly opts: { rpcUrl: string; privateKey?: string; ledger?: `0x${string}`; builderCode?: string; log: Logger },
  ) {
    this.client = createPublicClient({ chain: baseSepolia, transport: http(opts.rpcUrl, { timeout: 15_000 }) }) as PublicClient;
    this.wallet =
      opts.privateKey && opts.ledger
        ? createWalletClient({
            account: privateKeyToAccount(opts.privateKey as Hex, { nonceManager }),
            chain: baseSepolia,
            transport: http(opts.rpcUrl, { timeout: 15_000 }),
          })
        : null;
    // ERC-8021 data suffix, only when Val has registered a Builder Code (N8).
    this.dataSuffix = opts.builderCode ? Attribution.toDataSuffix({ codes: [opts.builderCode] }) : undefined;
    if (!this.wallet) opts.log.warn("attester disabled: ATTESTER_PRIVATE_KEY or LEDGER_ADDRESS not set; attestations stay pending");
  }

  get enabled(): boolean {
    return this.wallet !== null;
  }

  get address(): `0x${string}` | null {
    return this.wallet?.account?.address ?? null;
  }

  start(): void {
    if (!this.wallet || this.timer) return;
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Called after each enqueue: flush early once a full batch is waiting. */
  nudge(): void {
    if (!this.wallet) return;
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM attestations WHERE state = 'pending'`).get() as { n: number };
    if (n >= MAX_BATCH) void this.flush();
  }

  async balanceEth(): Promise<string | null> {
    if (!this.address) return null;
    try {
      return formatEther(await this.client.getBalance({ address: this.address }));
    } catch {
      return null;
    }
  }

  /** Paid answers that should be onchain by now and are not. */
  backlog(): number {
    const { n } = this.db
      .prepare(`SELECT COUNT(*) AS n FROM attestations WHERE state IN ('pending','sent','failed') AND created_at < ?`)
      .get(Date.now() - BACKLOG_AGE_MS) as { n: number };
    return n;
  }

  /** Say so before the ledger wallet runs dry, and when entries pile up, not after. */
  private async checkHealth(): Promise<void> {
    if (Date.now() - this.balanceCheckedAt < BALANCE_CHECK_MS) return;
    this.balanceCheckedAt = Date.now();
    const waiting = this.backlog();
    if (waiting > 0) this.opts.log.error({ alert: "ledger_backlog", waiting }, "paid answers have waited over an hour for the ledger");
    try {
      const wei = await this.client.getBalance({ address: this.address! });
      if (wei < LOW_BALANCE_WEI) this.opts.log.error({ alert: "ledger_wallet_low", address: this.address, balanceEth: formatEther(wei) }, "the ledger wallet needs Base Sepolia ETH");
    } catch (err) {
      this.opts.log.warn({ err: safeError(err) }, "could not read the ledger wallet's balance");
    }
  }

  async flush(): Promise<void> {
    if (!this.wallet || this.flushing) return;
    this.flushing = true;
    const log = this.opts.log;
    try {
      await this.checkHealth();
      const rows = this.db
        .prepare(`SELECT * FROM attestations WHERE state IN ('pending','sent','failed') AND next_attempt_at <= ? ORDER BY created_at LIMIT ?`)
        .all(Date.now(), MAX_BATCH) as unknown as Row[];
      if (rows.length === 0) return;

      // A row may already be onchain if an earlier send landed after its receipt timed out.
      const onchain = await Promise.all(
        rows.map((r) =>
          this.client
            .readContract({ address: this.opts.ledger!, abi: vigiliaLedgerAbi, functionName: "attestedAt", args: [r.request_id_hash] })
            .catch(() => 0n),
        ),
      );
      const todo: Row[] = [];
      for (const [i, r] of rows.entries()) {
        if (onchain[i]! > 0n) await this.markConfirmedFromChain(r);
        else todo.push(r);
      }
      if (todo.length === 0) return;

      try {
        await this.send(todo);
      } catch (err) {
        const msg = safeError(err);
        if (todo.length > 1) {
          // One bad row reverts the whole batch. Simulate each row alone: the ones that would
          // revert are set aside, the rest go out again on the next flush without waiting.
          const bad = await this.findRevertingRows(todo);
          if (bad.size > 0 && bad.size < todo.length) {
            this.backoff(todo.filter((r) => bad.has(r.request_id)), msg);
            for (const r of todo.filter((r) => !bad.has(r.request_id))) {
              this.db.prepare(`UPDATE attestations SET state = 'pending' WHERE request_id = ?`).run(r.request_id);
            }
            log.error({ err: msg, isolated: bad.size, count: todo.length }, "attestation batch reverted; isolated the bad rows");
            return;
          }
        }
        this.backoff(todo, msg);
        log.error({ err: msg, count: todo.length }, "attestation flush failed; will retry with backoff");
      }
    } finally {
      this.flushing = false;
    }
  }

  private item(r: Row) {
    return {
      requestId: r.request_id_hash,
      responseHash: r.response_hash,
      token: r.token,
      feedUpdatedAt: BigInt(r.feed_updated_at),
      feedAnswer: BigInt(r.feed_answer),
      status: r.feed_status,
      band: r.band,
      route: r.route,
    };
  }

  private async send(todo: Row[]): Promise<void> {
    const wallet = this.wallet!;
    const hash = await wallet.writeContract({
      address: this.opts.ledger!,
      abi: vigiliaLedgerAbi,
      functionName: "attestBatch",
      args: [todo.map((r) => this.item(r))],
      chain: baseSepolia,
      account: wallet.account!,
      dataSuffix: this.dataSuffix,
    });
    const ids = todo.map((r) => r.request_id);
    const mark = this.db.prepare(`UPDATE attestations SET state = 'sent', tx_hash = ? WHERE request_id = ?`);
    for (const id of ids) mark.run(hash, id);

    const receipt = await this.client.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (receipt.status !== "success") throw new Error(`attestBatch reverted in ${hash}`);
    const done = this.db.prepare(
      `UPDATE attestations SET state = 'confirmed', tx_hash = ?, block_number = ?, ledger = ?, confirmed_at = ?, last_error = NULL WHERE request_id = ?`,
    );
    for (const id of ids) done.run(hash, Number(receipt.blockNumber), this.opts.ledger!, Date.now(), id);
    this.opts.log.info({ tx: hash, count: ids.length, block: Number(receipt.blockNumber) }, "attestations confirmed");
  }

  /** Simulate each row as a single attest() and return the ids of the ones that would revert. */
  private async findRevertingRows(rows: Row[]): Promise<Set<string>> {
    const bad = new Set<string>();
    for (const r of rows) {
      try {
        await this.client.simulateContract({
          address: this.opts.ledger!,
          abi: vigiliaLedgerAbi,
          functionName: "attest",
          args: [this.item(r)],
          account: this.wallet!.account!,
        });
      } catch (err) {
        // Only a revert marks a row as bad; a network error says nothing about the row.
        if (isRevert(err) || /revert/i.test(String(err))) bad.add(r.request_id);
      }
    }
    return bad;
  }

  private backoff(rows: Row[], msg: string): void {
    const retry = this.db.prepare(
      `UPDATE attestations SET attempts = attempts + 1, last_error = ?, next_attempt_at = ?,
         state = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE 'pending' END
       WHERE request_id = ?`,
    );
    for (const r of rows) {
      const delay = r.attempts + 1 >= MAX_ATTEMPTS ? FAILED_RETRY_MS : Math.min(600_000, 2 ** r.attempts * 15_000);
      retry.run(msg, Date.now() + delay, MAX_ATTEMPTS, r.request_id);
    }
  }

  /**
   * The ledger already holds this row (an earlier send landed after its receipt timed out, or a
   * retry raced it). Record the transaction and block it landed in, so the proof page can link it.
   */
  private async markConfirmedFromChain(r: Row): Promise<void> {
    const where = (await this.locateOnchain(r).catch(() => null)) ?? { tx: r.tx_hash, block: r.block_number };
    this.db
      .prepare(`UPDATE attestations SET state = 'confirmed', tx_hash = ?, block_number = ?, ledger = ?, confirmed_at = ?, last_error = NULL WHERE request_id = ?`)
      .run(where.tx, where.block, this.opts.ledger!, Date.now(), r.request_id);
  }

  private async locateOnchain(r: Row): Promise<{ tx: string; block: number } | null> {
    if (r.tx_hash) {
      const receipt = await this.client.getTransactionReceipt({ hash: r.tx_hash as Hex }).catch(() => null);
      if (receipt?.status === "success") return { tx: r.tx_hash, block: Number(receipt.blockNumber) };
    }
    // Scan forward for the Attested event from about when the row was created.
    const head = await this.client.getBlockNumber();
    const ageBlocks = BigInt(Math.max(0, Math.floor((Date.now() - r.created_at) / 1000 / BLOCK_SECONDS) + 300));
    let from = head > ageBlocks ? head - ageBlocks : 0n;
    for (let i = 0; i < LOG_MAX_CHUNKS && from <= head; i++) {
      const to = from + LOG_CHUNK - 1n < head ? from + LOG_CHUNK - 1n : head;
      const logs = await this.client.getContractEvents({
        address: this.opts.ledger!,
        abi: vigiliaLedgerAbi,
        eventName: "Attested",
        args: { requestId: r.request_id_hash },
        fromBlock: from,
        toBlock: to,
      });
      const hit = logs[0];
      if (hit?.transactionHash && hit.blockNumber !== null) return { tx: hit.transactionHash, block: Number(hit.blockNumber) };
      from = to + 1n;
    }
    return null;
  }
}
