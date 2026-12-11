// Base Tokenized Stocks API (public, no key). Reference data only: nav_price is not a live bid/ask.
import { WAD } from "@vigilia/shared";
import type { Logger } from "pino";

export interface BaseToken {
  address: `0x${string}`;
  ticker: string;
  name: string;
  decimals: number;
  multiplierWad: bigint | null;
  pausedFeatures: string[];
}

export interface NavFeed {
  token: `0x${string}`;
  feed: `0x${string}`;
}

const isAddress = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

/** The list may come bare or wrapped (`{ data: [...] }`); take the first array we find. */
function firstArray(json: unknown): Record<string, unknown>[] {
  if (Array.isArray(json)) return json as Record<string, unknown>[];
  if (json && typeof json === "object") {
    for (const v of Object.values(json)) if (Array.isArray(v)) return v as Record<string, unknown>[];
  }
  return [];
}

/** Multiplier may arrive as a decimal ("1.0") or WAD-scaled integer ("1000000000000000000"). */
export function parseMultiplier(v: unknown): bigint | null {
  if (typeof v === "number" && Number.isFinite(v)) v = String(v);
  if (typeof v !== "string" || !/^\d+(\.\d+)?$/.test(v)) return null;
  if (!v.includes(".") && v.length > 12) return BigInt(v);
  const [i = "0", f = ""] = v.split(".");
  return BigInt(i) * WAD + BigInt((f + "0".repeat(18)).slice(0, 18));
}

/** Paused if any oracle- or price-related feature is paused (AGENT.md 6.3). */
export const isPricePaused = (features: string[]) => features.some((f) => /^all$|oracle|price|nav/i.test(f));

export class BaseStocksApi {
  private listCache: { at: number; tokens: BaseToken[] } | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly log: Logger,
    private readonly ttlMs = 5 * 60_000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async get(path: string): Promise<unknown> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`Base tokenized stocks API ${path} returned ${res.status}`);
    return res.json();
  }

  async list(): Promise<BaseToken[]> {
    if (this.listCache && Date.now() - this.listCache.at < this.ttlMs) return this.listCache.tokens;
    const rows = firstArray(await this.get(""));
    const tokens: BaseToken[] = [];
    for (const r of rows) {
      const address = r.contract_address ?? r.address;
      if (!isAddress(address)) continue;
      const paused = Array.isArray(r.paused_features) ? r.paused_features.filter((x): x is string => typeof x === "string") : [];
      tokens.push({
        address: address.toLowerCase() as `0x${string}`,
        ticker: String(r.symbol ?? r.ticker ?? "").toUpperCase(),
        name: String(r.name ?? ""),
        decimals: Number(r.decimals ?? 18),
        multiplierWad: parseMultiplier(r.multiplier),
        pausedFeatures: paused,
      });
    }
    if (tokens.length === 0) throw new Error("Base tokenized stocks API returned no tokens");
    this.listCache = { at: Date.now(), tokens };
    return tokens;
  }

  /** Official feed addresses per token (N5). Tolerant of field names; logs what it skips. */
  async navFeeds(): Promise<NavFeed[]> {
    const rows = firstArray(await this.get("/nav-feeds"));
    const out: NavFeed[] = [];
    for (const r of rows) {
      const token = r.contract_address ?? r.token_address ?? r.token;
      const feed = r.feed_address ?? r.nav_feed_address ?? r.chainlink_feed_address ?? r.feed;
      if (isAddress(token) && isAddress(feed)) out.push({ token: token.toLowerCase() as `0x${string}`, feed: feed.toLowerCase() as `0x${string}` });
      else this.log.warn({ keys: Object.keys(r) }, "nav-feeds row skipped: could not find token and feed addresses");
    }
    return out;
  }
}
