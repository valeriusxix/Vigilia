import "./loadEnvFile";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pino } from "pino";
import { DEFAULT_VOL_CONFIG } from "@vigilia/engine";
import { VERSION } from "@vigilia/shared";
import { ClaudeAdvisor } from "./advise/claude";
import { createApp } from "./app";
import { Attester } from "./attester";
import { calendarCoversThrough, loadCalendar, loadFeeds } from "./config";
import { openDb } from "./db";
import { loadEnv, networkFor } from "./env";
import { usdcPaymentChain } from "./chain/usdc";
import { LiveMarket } from "./market";
import { PaymentDesk } from "./payments";
import { safeError } from "./safeError";
import { facilitatorConfig, type PaymentOptions } from "./x402";

const env = loadEnv();

// N7: secrets never reach the logs, even by accident.
const log = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: ["*.privateKey", "*.apiKey", "*.ATTESTER_PRIVATE_KEY", "*.ANTHROPIC_API_KEY", "*.ANTHROPIC_AUTH_TOKEN", "*.CDP_API_KEY_SECRET", "req.headers.authorization", 'req.headers["payment-signature"]'],
    censor: "[redacted]",
  },
  // A last net for any line that logs an error as it came: addresses and keys are taken out here too.
  serializers: { err: safeError },
});
for (const note of env.notes) log.warn(note);

const calendar = loadCalendar();

/** Warn ahead of time when the holiday list is about to run out, so it gets extended before it matters. */
const CALENDAR_WARN_DAYS = 60;
function checkCalendarCoverage() {
  const through = calendarCoversThrough(calendar);
  const daysLeft = through ? Math.floor((through.getTime() - Date.now()) / 86_400_000) : -1;
  if (daysLeft < CALENDAR_WARN_DAYS) {
    log.warn(
      { coversThrough: through?.toISOString().slice(0, 10) ?? null, daysLeft },
      "config/market-calendar.json holidays run out soon: add the next year's NYSE holidays or holidays will read as trading days",
    );
  }
}
checkCalendarCoverage();
setInterval(checkCalendarCoverage, 86_400_000).unref();
const feeds = loadFeeds();
mkdirSync(dirname(env.DATABASE_PATH), { recursive: true });
const db = openDb(env.DATABASE_PATH);

const market = new LiveMarket({
  rpcUrl: env.BASE_MAINNET_RPC_URL,
  apiUrl: env.BASE_TOKENIZED_STOCKS_API,
  feeds,
  liveness: calendar.liveness,
  vol: { lookbackDays: DEFAULT_VOL_CONFIG.lookbackDays, maxRounds: DEFAULT_VOL_CONFIG.maxRounds },
  log,
});

const attester = new Attester(db, {
  rpcUrl: env.BASE_SEPOLIA_RPC_URL,
  privateKey: env.ATTESTER_PRIVATE_KEY,
  ledger: env.LEDGER_ADDRESS as `0x${string}` | undefined,
  builderCode: env.BUILDER_CODE,
  log,
});
attester.start();

const advisor =
  env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN
    ? new ClaudeAdvisor(
        { apiKey: env.ANTHROPIC_API_KEY, authToken: env.ANTHROPIC_AUTH_TOKEN, baseURL: env.ANTHROPIC_BASE_URL },
        env.ANTHROPIC_MODEL,
      )
    : null;
if (!advisor) log.warn("advisor disabled: no ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN; /v1/advise returns 503 and is never charged");
else if (env.ANTHROPIC_BASE_URL) log.info({ host: new URL(env.ANTHROPIC_BASE_URL).host }, "advisor via gateway");

const network = networkFor(env);
// loadEnv only lets X402_PAY_TO be missing when ALLOW_UNPAID says so.
const payment: PaymentOptions | null = env.X402_PAY_TO
  ? {
      network,
      payTo: env.X402_PAY_TO as `0x${string}`,
      facilitator: facilitatorConfig({
        network,
        url: env.X402_FACILITATOR_URL,
        cdp: { apiKeyId: env.CDP_API_KEY_ID, apiKeySecret: env.CDP_API_KEY_SECRET },
      }),
    }
  : null;
if (!payment) log.warn("payments are off (ALLOW_UNPAID): paid routes answer for free");

const desk = new PaymentDesk(db, {
  log,
  ownWallets: env.ownWallets,
  advisoryDailyLimit: env.ADVISE_DAILY_LIMIT,
  advisoryDailyLimitPerPayer: env.ADVISE_DAILY_LIMIT_PER_WALLET,
  chain: usdcPaymentChain(network, network === "eip155:8453" ? env.BASE_MAINNET_RPC_URL : env.BASE_SEPOLIA_RPC_URL),
  onSettled: () => attester.nudge(),
});
desk.start();

const app = createApp({
  market,
  calendar,
  db,
  attester,
  advisor,
  payment,
  desk,
  log,
  network,
  ledgerAddress: env.LEDGER_ADDRESS ?? null,
  corsOrigins: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
  version: VERSION,
  trustProxyHops: env.TRUST_PROXY_HOPS,
});

const server = app.listen(env.PORT, () => log.info({ port: env.PORT, network }, "vigilia api up"));

let shuttingDown = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ sig }, "shutting down");
    attester.stop();
    desk.stop();
    // Keep-alive sockets would hold server.close() open forever: drop the idle ones now and,
    // if a request is still running after 10 s, the rest.
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => {
      log.warn("forcing shutdown: requests still open after 10 s");
      server.closeAllConnections();
    }, 10_000).unref();
  });
}
