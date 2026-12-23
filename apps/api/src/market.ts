// Everything the routes need from the outside world sits behind MarketData,
// so tests can swap in fixed data and the engine stays pure.
import type { Round } from "@vigilia/engine";
import { createPublicClient, http, type PublicClient } from "viem";
import { base } from "viem/chains";
import type { Logger } from "pino";
import { BaseStocksApi, isPricePaused, type BaseToken } from "./chain/baseApi";
import { readLatest, readMultiplier, readSequencerDown, walkBack } from "./chain/feeds";
import type { FeedsFile, LivenessConfig } from "./config";
import { safeError } from "./safeError";

export interface TokenInfo {
  address: `0x${string}`;
  ticker: string;
  name: string;
  feed: `0x${string}` | null;
}

export interface MarketSnapshot {
  token: TokenInfo;
  roundId: bigint;
  answer: bigint;
  decimals: number;
  updatedAt: number;
  multiplierWad: bigint;
  multiplierChangeScheduled: boolean;
  paused: boolean;
  sequencerDown: boolean;
  maxLiveAgeSeconds: number;
  /** Checks that could not run for this reading, in words the customer sees with the answer. */
  checksMissed: string[];
  rounds: Round[];
}

/** Base's list is refreshed every 5 minutes; older than this, its pause flags may be out of date. */
const LIST_AGE_WARN_SECONDS = 15 * 60;

/** A check that is off, or could not run, is said out loud: silence would read as "all fine". */
export function missedChecks(c: { pauseKnown: boolean; multiplierOnchain: boolean; sequencerChecked: boolean; listAgeSeconds: number }): string[] {
  const out: string[] = [];
  if (!c.pauseKnown) out.push("Base's token list did not say whether this token is paused, so a pause would not show here.");
  else if (c.listAgeSeconds > LIST_AGE_WARN_SECONDS)
    out.push(`Base's token list could not be refreshed for ${Math.round(c.listAgeSeconds / 60)} minutes, so a new pause may not show here yet.`);
  if (!c.multiplierOnchain) out.push("The share multiplier could not be read onchain. This answer uses the one Base's API lists, and a scheduled change would not show here.");
  if (!c.sequencerChecked) out.push("Whether Base's sequencer was up could not be checked, so an outage would not show here.");
  return out;
}

export class UnknownTokenError extends Error {}
export class NoFeedError extends Error {}

export interface MarketData {
  listTokens(): Promise<TokenInfo[]>;
  /** Latest reading only (cheap), for /v1/stocks. */
  latest(token: `0x${string}`): Promise<Omit<MarketSnapshot, "rounds">>;
  /** Latest reading plus round history, for paid routes. */
  snapshot(token: `0x${string}`, nowSec: number): Promise<MarketSnapshot>;
  health(): Promise<{ feedsReachable: boolean }>;
}

interface Cached<T> {
  at: number;
  value: T;
}

export class LiveMarket implements MarketData {
  private readonly client: PublicClient;
  private readonly api: BaseStocksApi;
  private feedMap = new Map<string, `0x${string}`>();
  private feedMapLoadedAt = 0;
  private latestCache = new Map<string, Cached<Omit<MarketSnapshot, "rounds">>>();
  private roundsCache = new Map<string, Cached<Round[]>>();
  /** Reads in progress, so concurrent requests for one token share a single read. */
  private latestInFlight = new Map<string, Promise<Omit<MarketSnapshot, "rounds">>>();
  private roundsInFlight = new Map<string, Promise<Round[]>>();

  constructor(
    private readonly opts: {
      rpcUrl: string;
      apiUrl: string;
      feeds: FeedsFile;
      liveness: LivenessConfig;
      vol: { lookbackDays: number; maxRounds: number };
      log: Logger;
    },
  ) {
    // The free Base RPC answers 429 when a burst of separate calls arrives at once. Reads made in
    // the same tick are folded into one Multicall3 call, and a 429 is retried with backoff.
    this.client = createPublicClient({
      chain: base,
      batch: { multicall: { wait: 16, batchSize: 4096 } },
      transport: http(opts.rpcUrl, { timeout: 10_000, retryCount: 4, retryDelay: 400 }),
    }) as PublicClient;
    this.api = new BaseStocksApi(opts.apiUrl, opts.log);
    for (const f of opts.feeds.feeds) this.feedMap.set(f.token, f.feed);
  }

  /** Config wins; when it is empty, fall back to Base's official nav-feeds endpoint (N5). */
  private async feeds(): Promise<Map<string, `0x${string}`>> {
    if (this.opts.feeds.feeds.length > 0) return this.feedMap;
    if (Date.now() - this.feedMapLoadedAt < 5 * 60_000 && this.feedMap.size > 0) return this.feedMap;
    try {
      const rows = await this.api.navFeeds();
      this.feedMap = new Map(rows.map((r) => [r.token, r.feed]));
      this.feedMapLoadedAt = Date.now();
    } catch (err) {
      this.opts.log.warn({ err: safeError(err) }, "could not load nav-feeds; tokens will have no feed");
    }
    return this.feedMap;
  }

  private toInfo(t: BaseToken, feeds: Map<string, `0x${string}`>): TokenInfo {
    return { address: t.address, ticker: t.ticker, name: t.name, feed: feeds.get(t.address) ?? null };
  }

  async listTokens(): Promise<TokenInfo[]> {
    const [tokens, feeds] = await Promise.all([this.api.list(), this.feeds()]);
    // Only tokens that appear in both the Base list and the feed list (AGENT.md 6.1).
    return tokens.filter((t) => feeds.has(t.address)).map((t) => this.toInfo(t, feeds));
  }

  private async baseToken(address: `0x${string}`): Promise<BaseToken> {
    const t = (await this.api.list()).find((x) => x.address === address);
    if (!t) throw new UnknownTokenError(`${address} is not in Base's tokenized stock list`);
    return t;
  }

  async latest(address: `0x${string}`): Promise<Omit<MarketSnapshot, "rounds">> {
    const hit = this.latestCache.get(address);
    if (hit && Date.now() - hit.at < 15_000) return hit.value;
    const pending = this.latestInFlight.get(address);
    if (pending) return pending;
    const read = this.readLatestFor(address).finally(() => this.latestInFlight.delete(address));
    this.latestInFlight.set(address, read);
    return read;
  }

  private async readLatestFor(address: `0x${string}`): Promise<Omit<MarketSnapshot, "rounds">> {
    const [t, feeds] = await Promise.all([this.baseToken(address), this.feeds()]);
    const feed = feeds.get(address);
    if (!feed) throw new NoFeedError(`no verified Chainlink feed for ${t.ticker || address}`);
    const nowSec = Math.floor(Date.now() / 1000);

    const [latest, mult, seq] = await Promise.all([
      readLatest(this.client, feed),
      readMultiplier(this.client, address, nowSec).catch((err) => {
        this.opts.log.warn({ token: t.ticker, err: safeError(err) }, "B20 multiplier read failed; using the Base API value");
        return null;
      }),
      this.opts.feeds.sequencerUptimeFeed ? readSequencerDown(this.client, this.opts.feeds.sequencerUptimeFeed, nowSec) : Promise.resolve(false),
    ]);
    const multiplierWad = mult?.multiplierWad ?? t.multiplierWad;
    if (multiplierWad === null || multiplierWad <= 0n) throw new Error(`no multiplier for ${t.ticker}`);

    const live = this.opts.liveness;
    const value = {
      token: this.toInfo(t, feeds),
      roundId: latest.roundId,
      answer: latest.answer,
      decimals: latest.decimals,
      updatedAt: latest.updatedAt,
      multiplierWad,
      multiplierChangeScheduled: mult?.changeScheduled ?? false,
      paused: isPricePaused(t.pausedFeatures ?? []),
      sequencerDown: seq,
      checksMissed: missedChecks({
        pauseKnown: t.pausedFeatures !== null,
        multiplierOnchain: mult !== null,
        sequencerChecked: this.opts.feeds.sequencerUptimeFeed !== null,
        listAgeSeconds: this.api.listAgeSeconds(),
      }),
      // calibrate writes these keyed by token address; ticker keys still work if set by hand
      maxLiveAgeSeconds: live.maxLiveAgeSeconds[address.toLowerCase()] ?? live.maxLiveAgeSeconds[t.ticker] ?? live.defaultMaxLiveAgeSeconds,
    };
    this.latestCache.set(address, { at: Date.now(), value });
    return value;
  }

  async snapshot(address: `0x${string}`, nowSec: number): Promise<MarketSnapshot> {
    const latest = await this.latest(address);
    const head: Round = { roundId: latest.roundId, answer: latest.answer, updatedAt: latest.updatedAt };
    const cached = this.roundsCache.get(address);
    let history: Round[];
    if (cached && Date.now() - cached.at <= 10 * 60_000) {
      history = cached.value;
    } else {
      let walk = this.roundsInFlight.get(address);
      if (!walk) {
        walk = walkBack(this.client, latest.token.feed!, head, { ...this.opts.vol, nowSec }).finally(() => this.roundsInFlight.delete(address));
        this.roundsInFlight.set(address, walk);
      }
      history = await walk;
      this.roundsCache.set(address, { at: Date.now(), value: history });
    }
    // History is cached for 10 minutes; the latest round may be newer than the cached walk.
    const last = history[history.length - 1];
    const rounds = last && last.updatedAt >= head.updatedAt ? history : [...history, head];
    return { ...latest, rounds };
  }

  async health(): Promise<{ feedsReachable: boolean }> {
    try {
      const feeds = await this.feeds();
      const first = feeds.values().next().value;
      if (!first) return { feedsReachable: false };
      await readLatest(this.client, first);
      return { feedsReachable: true };
    } catch {
      return { feedsReachable: false };
    }
  }
}
