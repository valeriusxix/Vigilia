import "dotenv/config";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pino } from "pino";
import { DEFAULT_VOL_CONFIG } from "@vigilia/engine";
import { VERSION } from "@vigilia/shared";
import { ClaudeAdvisor } from "./advise/claude";
import { createApp } from "./app";
import { Attester } from "./attester";
import { loadCalendar, loadFeeds } from "./config";
import { openDb } from "./db";
import { loadEnv, networkFor } from "./env";
import { LiveMarket } from "./market";
import { buildPaymentMiddleware } from "./x402";

const env = loadEnv();

// N7: secrets never reach the logs, even by accident.
const log = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: ["*.privateKey", "*.apiKey", "*.ATTESTER_PRIVATE_KEY", "*.ANTHROPIC_API_KEY", "*.ANTHROPIC_AUTH_TOKEN", "*.CDP_API_KEY_SECRET", "req.headers.authorization", 'req.headers["payment-signature"]'],
    censor: "[redacted]",
  },
});

const calendar = loadCalendar();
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
const payment = env.X402_PAY_TO
  ? buildPaymentMiddleware({ network, payTo: env.X402_PAY_TO as `0x${string}`, facilitator: env.X402_FACILITATOR_URL })
  : null;
if (!payment) log.warn("x402 disabled: X402_PAY_TO not set; paid routes answer for free (dev only)");
if (!payment && env.NODE_ENV === "production") throw new Error("X402_PAY_TO is required in production");

const app = createApp({
  market,
  calendar,
  db,
  attester,
  advisor,
  payment,
  log,
  network,
  ledgerAddress: env.LEDGER_ADDRESS ?? null,
  ownWallets: env.ownWallets,
  corsOrigins: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
  version: VERSION,
});

const server = app.listen(env.PORT, () => log.info({ port: env.PORT, network }, "vigilia api up"));

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    attester.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
