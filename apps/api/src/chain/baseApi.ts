// Base Tokenized Stocks API (public, no key). Reference data only: nav_price is not a live bid/ask.
import { WAD } from "@vigilia/shared";
import type { Logger } from "pino";
import { safeError } from "../safeError";

export interface BaseToken {
  address: `0x${string}`;
  /** The underlying stock's ticker (TSLA). Base symbols add a lowercase "c" (TSLAc); see `symbol`. */
  ticker: string;
  /** The token symbol exactly as Base lists it (TSLAc, BRK.Bc). */
  symbol: string;
  name: string;
  decimals: number;
  multiplierWad: bigint | null;
  /** null when the API left the field out: then nobody knows whether the token is paused. */
  pausedFeatures: string[] | null;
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

/** "TSLAc" -> "TSLA", "BRK.Bc" -> "BRK.B". Base appends a lowercase c to the underlying ticker. */
export function underlyingTicker(symbol: string): string {
  const s = symbol.trim();
  return (/^[A-Z0-9.\-]+c$/.test(s) ? s.slice(0, -1) : s).toUpperCase();
}

/** Finds a next-page token wherever the API puts it (top level or one object down). */
export function nextPageToken(json: unknown): string | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const keys = ["next_page_token", "nextPageToken", "next_cursor", "cursor"];
  const look = (o: Record<string, unknown>) => {
    for (const k of keys) if (typeof o[k] === "string" && o[k]) return o[k] as string;
    return null;
  };
  const top = json as Record<string, unknown>;
  const hit = look(top);
  if (hit) return hit;
  for (const v of Object.values(top)) if (v && typeof v === "object" && !Array.isArray(v)) {
    const inner = look(v as Record<string, unknown>);
    if (inner) return inner;
  }
  return null;
}

const MAX_PAGES = 50;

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

/** How long a stale token list may stand in for a fresh one while Base's API is down. */
const MAX_STALE_MS = 24 * 60 * 60_000;

export class BaseStocksApi {
  private listCache: { at: number; tokens: BaseToken[] } | null = null;
  private listInFlight: Promise<BaseToken[]> | null = null;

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

  /**
   * Reads every page. The list endpoint returns a page at a time with a next_page_token;
   * stops when there is no token, a page adds nothing new, or MAX_PAGES is reached.
   */
  private async getAll(path: string, key: (r: Record<string, unknown>) => string | null): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let token: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const json = await this.get(token ? `${path}${sep}page_token=${encodeURIComponent(token)}` : path);
      let added = 0;
      for (const r of firstArray(json)) {
        const k = key(r);
        if (k && seen.has(k)) continue;
        if (k) seen.add(k);
        out.push(r);
        added++;
      }
      const next = nextPageToken(json);
      if (!next || next === token || added === 0) break;
      token = next;
      if (page === MAX_PAGES - 1) this.log.warn({ path, pages: MAX_PAGES }, "stopped paging the Base API at the page limit");
    }
    return out;
  }

  /**
   * The token list, cached for `ttlMs`. Concurrent callers share one request. If Base's API
   * fails, the last good list keeps serving (up to a day old) so a short outage there doesn't
   * take every paid route down with it.
   */
  async list(): Promise<BaseToken[]> {
    if (this.listCache && Date.now() - this.listCache.at < this.ttlMs) return this.listCache.tokens;
    if (this.listInFlight) return this.listInFlight;
    this.listInFlight = this.fetchList()
      .then((tokens) => {
        this.listCache = { at: Date.now(), tokens };
        return tokens;
      })
      .catch((err: unknown) => {
        const cache = this.listCache;
        if (cache && Date.now() - cache.at < MAX_STALE_MS) {
          this.log.warn({ err: safeError(err), ageSeconds: Math.round((Date.now() - cache.at) / 1000) }, "Base token list refresh failed; serving the last good list");
          return cache.tokens;
        }
        throw err;
      })
      .finally(() => {
        this.listInFlight = null;
      });
    return this.listInFlight;
  }

  /** How old the list being served is. It should never pass a few minutes while Base's API is up. */
  listAgeSeconds(): number {
    return this.listCache ? Math.round((Date.now() - this.listCache.at) / 1000) : 0;
  }

  private async fetchList(): Promise<BaseToken[]> {
    const rows = await this.getAll("", (r) => {
      const a = r.contract_address ?? r.address;
      return isAddress(a) ? a.toLowerCase() : null;
    });
    const tokens: BaseToken[] = [];
    for (const r of rows) {
      const address = r.contract_address ?? r.address;
      if (!isAddress(address)) continue;
      const paused = Array.isArray(r.paused_features) ? r.paused_features.filter((x): x is string => typeof x === "string") : null;
      const symbol = String(r.symbol ?? r.ticker ?? "");
      const decimals = Number(r.decimals ?? 18);
      tokens.push({
        address: address.toLowerCase() as `0x${string}`,
        ticker: underlyingTicker(symbol),
        symbol,
        name: String(r.name ?? ""),
        decimals: Number.isInteger(decimals) && decimals >= 0 ? decimals : 18,
        multiplierWad: parseMultiplier(r.multiplier),
        pausedFeatures: paused,
      });
    }
    if (tokens.length === 0) throw new Error("Base tokenized stocks API returned no tokens");
    return tokens;
  }

  /** Official feed addresses per token (N5). Tolerant of field names; logs what it skips. */
  async navFeeds(): Promise<NavFeed[]> {
    const rows = await this.getAll("/nav-feeds", (r) => {
      const t = r.contract_address ?? r.token_address ?? r.token;
      return isAddress(t) ? t.toLowerCase() : null;
    });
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
