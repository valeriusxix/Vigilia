// Measures how the tokenized-equity feeds really update (AGENT.md 6.3), so the session
// model and maxLiveAge rest on observation rather than assumption.
//
//   pnpm calibrate            print the findings (it never writes config: every token keeps the
//                             24 h heartbeat default, since 3x the median gap marked healthy quiet feeds stale)
//
// For each configured feed it walks back up to 14 days of rounds and reports:
//   - the median and p90 gap between updates while the session is open
//   - maxLiveAge = 3 x median gap, clamped to the calendar's [minSeconds, maxSeconds] (for reference)
//   - any update that landed while the calendar says the session is closed (the model is wrong there)
//   - the last update before each close and the first after each reopen, in New York time
import "../apps/api/src/loadEnvFile";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, type PublicClient } from "viem";
import { base } from "viem/chains";
import { isSessionOpen, maxLiveAgeFromGaps, sameOpenRun, type Calendar } from "@vigilia/engine";
import { readLatest, walkBack } from "../apps/api/src/chain/feeds";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const calPath = resolve(root, "config/market-calendar.json");
const feedsPath = resolve(root, "config/feeds.base-mainnet.json");
if (process.argv.includes("--write")) {
  console.error("--write was removed: calibrate only reports. Every token uses the heartbeat default in market-calendar.json.");
  process.exit(2);
}
const rpc = process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
const client = createPublicClient({ chain: base, transport: http(rpc, { timeout: 15_000, retryCount: 3 }) }) as PublicClient;

type CalFile = Omit<Calendar, "holidays"> & {
  holidays: Record<string, string[]> | string[];
  liveness: { minSeconds: number; maxSeconds: number; defaultMaxLiveAgeSeconds: number; maxLiveAgeSeconds: Record<string, number> };
} & Record<string, unknown>;

const ny = (sec: number) =>
  new Date(sec * 1000).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " ET";

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]!;
};

async function main() {
  const raw = JSON.parse(readFileSync(calPath, "utf8")) as CalFile;
  // The file groups holidays by year; the engine wants one flat list (as the API's loader does).
  const cal = { ...raw, holidays: Array.isArray(raw.holidays) ? raw.holidays : Object.values(raw.holidays).flat() };
  const { feeds } = JSON.parse(readFileSync(feedsPath, "utf8")) as { feeds: { ticker: string; token: string; feed: `0x${string}` }[] };
  if (feeds.length === 0) {
    console.error("config/feeds.base-mainnet.json has no feeds. Run `pnpm verify-feeds --from-nav-feeds` first.");
    process.exit(1);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  let failed = 0;

  for (const f of feeds) {
    // One unreadable feed should not hide the report for the others.
    let rounds: Awaited<ReturnType<typeof walkBack>>;
    try {
      const latest = await readLatest(client, f.feed);
      rounds = await walkBack(client, f.feed, latest, { lookbackDays: 14, maxRounds: 3000, nowSec });
    } catch (err) {
      failed++;
      console.log(`\n${f.ticker} ${f.feed}\n  could not be read: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
      continue;
    }
    if (rounds.length === 0) {
      console.log(`\n${f.ticker} ${f.feed}\n  no rounds in the last 14 days`);
      continue;
    }
    const gaps: number[] = [];
    const offSession: number[] = [];
    const edges: string[] = [];
    for (let i = 1; i < rounds.length; i++) {
      const a = rounds[i - 1]!;
      const b = rounds[i]!;
      const da = new Date(a.updatedAt * 1000);
      const db = new Date(b.updatedAt * 1000);
      if (!isSessionOpen(db, cal)) offSession.push(b.updatedAt);
      if (sameOpenRun(da, db, cal)) gaps.push(b.updatedAt - a.updatedAt);
      else edges.push(`last ${ny(a.updatedAt)}  ->  first ${ny(b.updatedAt)}`);
    }

    console.log(`\n${f.ticker} ${f.feed}`);
    console.log(`  ${rounds.length} rounds since ${ny(rounds[0]!.updatedAt)}`);
    if (gaps.length < 5) {
      console.log(`  only ${gaps.length} in-session gaps; not enough to calibrate, keeping the default`);
    } else {
      const med = pct(gaps, 0.5);
      // The engine's own rule, so this report and the API can never disagree on the arithmetic.
      const maxLive = maxLiveAgeFromGaps(gaps, { min: cal.liveness.minSeconds, max: cal.liveness.maxSeconds, fallback: cal.liveness.defaultMaxLiveAgeSeconds });
      console.log(`  in-session gaps: median ${med}s, p90 ${pct(gaps, 0.9)}s, max ${Math.max(...gaps)}s  ->  maxLiveAge ${maxLive}s`);
    }
    console.log(`  updates while the calendar says closed: ${offSession.length}${offSession.length ? ` (first: ${ny(offSession[0]!)})` : ""}`);
    for (const e of edges.slice(-4)) console.log(`  session edge: ${e}`);
  }

  console.log("\nCompare the session edges with the 20:00 ET boundary in market-calendar.json. Updates while closed mean the model is too narrow.");
  console.log(`The maxLiveAge figures are for reference: every token keeps the ${cal.liveness.defaultMaxLiveAgeSeconds}s heartbeat default.`);
  if (failed) {
    console.error(`${failed} of ${feeds.length} feed(s) could not be read.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
