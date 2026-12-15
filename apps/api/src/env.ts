import { z } from "zod";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const optionalAddress = z.preprocess((v) => (v === "" ? undefined : v), address.optional());
/** A receiving address: the zero address would burn every payment, so it is refused. */
const payToAddress = z.preprocess(
  (v) => (v === "" ? undefined : v),
  address.refine((a) => !/^0x0{40}$/.test(a), "must not be the zero address (payments sent there are burned)").optional(),
);
const optionalString = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(8402),
  NETWORK_MODE: z.enum(["testnet", "mainnet"]).default("testnet"),
  X402_PAY_TO: payToAddress,
  X402_FACILITATOR_URL: z.string().url().default("https://x402.org/facilitator"),
  CDP_API_KEY_ID: optionalString,
  CDP_API_KEY_SECRET: optionalString,
  BASE_MAINNET_RPC_URL: z.string().url().default("https://mainnet.base.org"),
  BASE_SEPOLIA_RPC_URL: z.string().url().default("https://sepolia.base.org"),
  BASE_TOKENIZED_STOCKS_API: z.string().url().default("https://api.coinbase.com/v1/tokenized-stocks"),
  ATTESTER_PRIVATE_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional()),
  LEDGER_ADDRESS: optionalAddress,
  BUILDER_CODE: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  // A gateway that speaks the Anthropic API (e.g. Orbio): its base URL and bearer token.
  ANTHROPIC_BASE_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  ANTHROPIC_AUTH_TOKEN: optionalString,
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),
  DATABASE_PATH: z.string().default("./data/vigilia.sqlite"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  OWN_WALLETS: z.string().default(""),
  LOG_LEVEL: z.string().default("info"),
  /**
   * How many reverse proxies sit in front of the API (Express "trust proxy"). Rate limits key on
   * the client IP, so this must match the deployment: 1 behind Railway's edge alone, 2 when the
   * site reaches the API through Vercel's /vapi rewrite as well. Too high lets a direct caller
   * spoof X-Forwarded-For; too low makes every visitor behind a proxy share one limit.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
});

export type Env = z.infer<typeof envSchema> & { ownWallets: Set<string> };

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment:\n${lines}`);
  }
  const env = parsed.data;
  // N8: mainnet only on Val's go-ahead. The switch is explicit and needs CDP keys.
  if (env.NETWORK_MODE === "mainnet" && (!env.CDP_API_KEY_ID || !env.CDP_API_KEY_SECRET)) {
    throw new Error("NETWORK_MODE=mainnet needs CDP_API_KEY_ID and CDP_API_KEY_SECRET (and Val's go-ahead, AGENT.md N8).");
  }
  const ownWallets = new Set(
    env.OWN_WALLETS.split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^0x[0-9a-f]{40}$/.test(s)),
  );
  return { ...env, ownWallets };
}

export const networkFor = (env: Pick<Env, "NETWORK_MODE">) =>
  env.NETWORK_MODE === "mainnet" ? ("eip155:8453" as const) : ("eip155:84532" as const);
