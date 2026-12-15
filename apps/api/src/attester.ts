// Attestation queue (AGENT.md 8.4). Persisted in SQLite, flushed in batches by a worker.
// It never blocks or delays an API response: routes only enqueue.
import { FEED_STATUSES, RISK_BANDS, ROUTES, requestIdHash, responseHash, vigiliaLedgerAbi, type RouteName } from "@vigilia/shared";
import { Attribution } from "ox/erc8021";
import type { Logger } from "pino";
import { createPublicClient, createWalletClient, formatEther, http, nonceManager, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import type { Db } from "./db";

export const LEDGER_CHAIN_ID = baseSepolia.id;
const MAX_BATCH = 20;
const FLUSH_MS = 15_000;
const MAX_ATTEMPTS = 8;
/** A row that used up its attempts is not abandoned: it is tried again this often. */
const FAILED_RETRY_MS = 3_600_000;
/** Base Sepolia makes a block every 2 s; used to find where to start a log search. */
const BLOCK_SECONDS = 2;
const LOG_CHUNK = 2_000n;
const LOG_MAX_CHUNKS = 30;

export interface AttestInput {
  requestId: string;
  route: RouteName;
  body: Record<string, unknown> & { token: { address: string }; feed: { answer: string; updatedAt: string; status: string }; gapRisk: { band: string } };
}

export interface AttestationRef {
  requestId: string;
  responseHash: `0x${string}`;
  status: "pending" | "confirmed" | "failed";
  chainId: number;
  txHash?: string;
  blockNumber?: number;
}

/** The reference returned with the response. The hash covers the body without `attestation`. */
export function attestationRef(requestId: string, body: Record<string, unknown>): AttestationRef {
  return { requestId, responseHash: responseHash(body), status: "pending", chainId: LEDGER_CHAIN_ID };
}

export function enqueue(db: Db, a: AttestInput, hash: `0x${string}`): void {
  const b = a.body;
  db.prepare(
    `INSERT OR IGNORE INTO attestations
     (request_id, request_id_hash, response_hash, token, feed_updated_at, feed_answer, feed_status, band, route, route_name, body, chain_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    a.requestId,
    requestIdHash(a.requestId),
    hash,
    b.token.address,
    Math.floor(Date.parse(b.feed.updatedAt) / 1000),
    b.feed.answer,
    FEED_STATUSES.indexOf(b.feed.status as (typeof FEED_STATUSES)[number]),
    RISK_BANDS.indexOf(b.gapRisk.band as (typeof RISK_BANDS)[number]),
    ROUTES[a.route].id,
    a.route,
    JSON.stringify(b),
    LEDGER_CHAIN_ID,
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
}

export function getAttestation(db: Db, requestId: string) {
  const r = db.prepare(`SELECT * FROM attestations WHERE request_id = ?`).get(requestId) as Row | undefined;
  return r ? present(r, true) : null;
}

export function recentAttestations(db: Db, limit: number) {
  const rows = db.prepare(`SELECT * FROM attestations ORDER BY created_at DESC LIMIT ?`).all(limit) as unknown as Row[];
  return rows.map((r) => present(r, false));
}

function present(r: Row, withBody: boolean) {
  const body = JSON.parse(r.body) as Record<string, unknown> & { token?: { ticker?: string } };
  return {
    requestId: r.request_id,
    requestIdHash: r.request_id_hash,
    responseHash: r.response_hash,
    route: r.route_name,
    token: r.token,
    ticker: body.token?.ticker ?? null,
    status: r.state === "confirmed" ? "confirmed" : r.state === "failed" ? "failed" : "pending",
    chainId: r.chain_id,
    txHash: r.tx_hash ?? undefined,
    blockNumber: r.block_number ?? undefined,
    createdAt: new Date(r.created_at).toISOString(),
    confirmedAt: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : undefined,
    ...(withBody ? { response: body } : {}),
  };
}

export class Attester {
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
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

  async flush(): Promise<void> {
    if (!this.wallet || this.flushing) return;
    this.flushing = true;
    const log = this.opts.log;
    try {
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
        const msg = errMessage(err);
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
      `UPDATE attestations SET state = 'confirmed', tx_hash = ?, block_number = ?, confirmed_at = ?, last_error = NULL WHERE request_id = ?`,
    );
    for (const id of ids) done.run(hash, Number(receipt.blockNumber), Date.now(), id);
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
        if (/revert/i.test(errMessage(err))) bad.add(r.request_id);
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
      .prepare(`UPDATE attestations SET state = 'confirmed', tx_hash = ?, block_number = ?, confirmed_at = ?, last_error = NULL WHERE request_id = ?`)
      .run(where.tx, where.block, Date.now(), r.request_id);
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

const errMessage = (err: unknown) => (err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300));
