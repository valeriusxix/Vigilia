// N5: every feed address must come from an official source and be checked onchain.
//
//   pnpm verify-feeds                 check every entry in config/feeds.base-mainnet.json
//   pnpm verify-feeds --from-nav-feeds  pull addresses from Base's official nav-feeds
//                                       endpoint, check each one, and write the ones that
//                                       pass into the config file
//
// Fails loudly (exit 1) on any mismatch. Needs BASE_MAINNET_RPC_URL (defaults to the public RPC).
import "../apps/api/src/loadEnvFile";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, type PublicClient } from "viem";
import { base } from "viem/chains";
import { pino } from "pino";
import { BaseStocksApi } from "../apps/api/src/chain/baseApi";
import { aggregatorV3Abi } from "../apps/api/src/chain/abis";
import { readLatest } from "../apps/api/src/chain/feeds";

const descriptionAbi = [{ type: "function", name: "description", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] }] as const;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const feedsPath = resolve(root, "config/feeds.base-mainnet.json");
const rpc = process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
const apiUrl = process.env.BASE_TOKENIZED_STOCKS_API || "https://api.coinbase.com/v1/tokenized-stocks";
const fromNav = process.argv.includes("--from-nav-feeds");

type Entry = { ticker: string; token: `0x${string}`; feed: `0x${string}` };
type FeedsFile = { _note?: string; chainId: number; sequencerUptimeFeed: `0x${string}` | null; feeds: Entry[] };

const NOTE_BASE =
  "Chainlink tokenized-equity feed proxy per B20 token address on Base mainnet (chain 8453). Fill from an official source only (AGENT.md N5): Base's Tokenized Stocks API GET /v1/tokenized-stocks/nav-feeds or Chainlink's 'Base Tokenized Equities (Coinbase B20)' docs page. Run `pnpm verify-feeds` after any change.";

/** The note is rewritten on every write, so it always says where the feeds came from and when. */
function noteFor(old: string | undefined, writtenOn: string): string {
  // Keep the sentence about the sequencer feed's source, which this script does not write.
  const seq = old?.match(/sequencerUptimeFeed is [^]*$/)?.[0];
  return `${NOTE_BASE} The feeds below were written by \`pnpm verify-feeds --from-nav-feeds\` on ${writtenOn}.${seq ? ` ${seq}` : ""}`;
}

const log = pino({ level: "warn" });
const client = createPublicClient({ chain: base, transport: http(rpc, { timeout: 15_000 }) }) as PublicClient;
const api = new BaseStocksApi(apiUrl, log);

/** "Coinbase TSLA / USD" mentions TSLA; "BRK.B" also matches "BRK B" or "BRKB". */
function descMentions(desc: string, ticker: string): boolean {
  const d = desc.toUpperCase();
  const t = ticker.toUpperCase();
  return [t, t.replace(/\./g, " "), t.replace(/\./g, ""), t.replace(/\./g, "/")].some((v) => d.includes(v));
}

function age(sec: number): string {
  const s = Math.floor(Date.now() / 1000) - sec;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} d`;
}

async function check(e: Entry, listed: Map<string, string>): Promise<string[]> {
  const problems: string[] = [];
  const ticker = listed.get(e.token.toLowerCase());
  if (!ticker) problems.push("token is not in Base's live token list");
  else if (e.ticker && ticker !== e.ticker.toUpperCase()) problems.push(`ticker mismatch: config ${e.ticker}, Base list ${ticker}`);
  try {
    const r = await readLatest(client, e.feed);
    if (r.decimals !== 8) problems.push(`decimals() is ${r.decimals}, expected 8`);
    let desc = "";
    try {
      desc = await client.readContract({ address: e.feed, abi: descriptionAbi, functionName: "description" });
    } catch {
      desc = "(no description())";
    }
    const price = Number(r.answer) / 10 ** r.decimals;
    console.log(`  ${(ticker ?? e.ticker).padEnd(6)} ${e.feed}  "${desc}"  answer ${price}  updated ${new Date(r.updatedAt * 1000).toISOString()} (${age(r.updatedAt)} ago)`);
    if (ticker && desc && !descMentions(desc, ticker)) problems.push(`description "${desc}" does not mention ${ticker}; check by hand`);
  } catch (err) {
    problems.push(`feed read failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return problems;
}

async function main() {
  const file = JSON.parse(readFileSync(feedsPath, "utf8")) as FeedsFile;
  if (file.chainId !== 8453) throw new Error(`feeds file chainId is ${file.chainId}, expected 8453`);

  const tokens = await api.list();
  const listed = new Map(tokens.map((t) => [t.address.toLowerCase(), t.ticker]));
  console.log(`Base token list: ${tokens.length} tokens (${tokens.map((t) => t.ticker).join(", ")})`);

  let entries: Entry[] = file.feeds;
  if (fromNav) {
    const nav = await api.navFeeds();
    console.log(`nav-feeds: ${nav.length} rows`);
    // A nav-feeds row whose token isn't in the live list isn't tradable on Base right now:
    // leave it out with a warning instead of failing the whole run.
    const unlisted = nav.filter((n) => !listed.has(n.token));
    for (const n of unlisted) console.warn(`    SKIP ${n.token}: has a nav feed but is not in Base's live token list, left out`);
    entries = nav.filter((n) => listed.has(n.token)).map((n) => ({ ticker: listed.get(n.token)!, token: n.token, feed: n.feed }));
  }
  if (entries.length === 0) {
    console.error("No feeds to check. Run with --from-nav-feeds, or copy addresses from Chainlink's docs page.");
    process.exit(1);
  }

  let failed = 0;
  const good: Entry[] = [];
  for (const e of entries) {
    const problems = await check(e, listed);
    if (problems.length) {
      failed++;
      for (const p of problems) console.error(`    FAIL ${e.ticker || e.token}: ${p}`);
    } else good.push(e);
  }

  if (fromNav) {
    file.feeds = good.sort((a, b) => a.ticker.localeCompare(b.ticker));
    file._note = noteFor(file._note, new Date().toISOString().slice(0, 10));
    writeFileSync(feedsPath, `${JSON.stringify(file, null, 2)}\n`);
    console.log(`\nWrote ${good.length} verified feeds to config/feeds.base-mainnet.json (${failed} left out).`);
  }
  if (!file.sequencerUptimeFeed) console.warn("\nNote: sequencerUptimeFeed is null. Add Base's L2 sequencer uptime feed from Chainlink's docs.");
  else {
    // The sequencer feed is checked too: a wrong address there would mark every price STALE, or none.
    try {
      const desc = await client.readContract({ address: file.sequencerUptimeFeed, abi: descriptionAbi, functionName: "description" });
      // Not readLatest: it rejects a zero answer, and 0 is how this feed says "up".
      const [, answer] = await client.readContract({ address: file.sequencerUptimeFeed, abi: aggregatorV3Abi, functionName: "latestRoundData" });
      console.log(`\nsequencer ${file.sequencerUptimeFeed}  "${desc}"  answer ${answer} (0 = up)`);
      if (!/sequencer/i.test(desc)) {
        failed++;
        console.error(`    FAIL sequencerUptimeFeed: description "${desc}" is not a sequencer uptime feed`);
      }
    } catch (err) {
      failed++;
      console.error(`    FAIL sequencerUptimeFeed: read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failed) {
    console.error(`\n${failed} feed(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll feeds check out.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
