import { z } from "zod";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const optionalAddress = z.preprocess((v) => (v === "" ? undefined : v), address.optional());
/** A receiving address: the zero address would burn every payment, so it is refused. */
const payToAddress = z.preprocess(
  (v) => (v === "" ? undefined : v),
  address.refine((a) => !/^0x0{40}$/.test(a), "must not be the zero address (payments sent there are burned)").optional(),
);
const optionalString = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());
/** An outside address must be https, so nobody on the way can read or change it. This machine may use http. */
const secureUrl = z.string().refine((u) => {
  if (!URL.canParse(u)) return false;
  const { protocol, hostname } = new URL(u);
  return protocol === "https:" || (protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname));
}, "must be an address that starts with https://");
/** A count left empty means "use the default", not zero. */
const count = (fallback: number) => z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(fallback));
const optionalUrl = z.preprocess((v) => (v === "" ? undefined : v), secureUrl.optional());
/** An explicit switch: only "1" or "true" turns it on. */
const flag = z
  .string()
  .optional()
  .transform((v) => v === "1" || v?.toLowerCase() === "true");

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(8402),
  NETWORK_MODE: z.enum(["testnet", "mainnet"]).default("testnet"),
  X402_PAY_TO: payToAddress,
  /** Answer paid routes for free. For local development; refused in production. */
  ALLOW_UNPAID: flag,
  /** Run without writing to the ledger. Answers then say so instead of promising an entry. */
  ALLOW_NO_LEDGER: flag,
  X402_FACILITATOR_URL: optionalUrl,
  CDP_API_KEY_ID: optionalString,
  CDP_API_KEY_SECRET: optionalString,
  BASE_MAINNET_RPC_URL: secureUrl.default("https://mainnet.base.org"),
  BASE_SEPOLIA_RPC_URL: secureUrl.default("https://sepolia.base.org"),
  BASE_TOKENIZED_STOCKS_API: secureUrl.default("https://api.coinbase.com/v1/tokenized-stocks"),
  ATTESTER_PRIVATE_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional()),
  LEDGER_ADDRESS: optionalAddress,
  BUILDER_CODE: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  // A gateway that speaks the Anthropic API (e.g. Orbio): its base URL and bearer token.
  ANTHROPIC_BASE_URL: optionalUrl,
  ANTHROPIC_AUTH_TOKEN: optionalString,
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),
  /** Claude calls allowed in any 24 hours: for everyone together, and for one paying wallet. */
  ADVISE_DAILY_LIMIT: count(100),
  ADVISE_DAILY_LIMIT_PER_WALLET: count(20),
  DATABASE_PATH: z.string().default("./data/vigilia.sqlite"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  OWN_WALLETS: z.string().default(""),
  LOG_LEVEL: z.string().default("info"),
  /**
   * How many reverse proxies sit in front of the API (Express "trust proxy"): 1 behind Railway's
   * edge, 0 with none. Rate limits count callers by the address this yields. The API can be reached
   * directly, so a higher number would let a caller choose the address it is counted under.
   */
  TRUST_PROXY_HOPS: count(1),
});

export type Env = z.infer<typeof envSchema> & {
  ownWallets: Set<string>;
  /** Settings that were changed or need attention, for the log. */
  notes: string[];
};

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
  const notes: string[] = [];
  const problems: string[] = [];

  // Payments: off only when someone says so, never because a setting went missing.
  if (!env.X402_PAY_TO && !env.ALLOW_UNPAID)
    problems.push("X402_PAY_TO is not set. Set it to your receiving address, or set ALLOW_UNPAID=1 to answer paid routes for free on your own machine.");
  if (env.ALLOW_UNPAID && env.NODE_ENV === "production") problems.push("ALLOW_UNPAID can't be used with NODE_ENV=production.");
  if (env.ALLOW_UNPAID && env.X402_PAY_TO) notes.push("ALLOW_UNPAID is ignored: X402_PAY_TO is set, so payments are on.");

  // The ledger: the same rule. Half a setup is always a mistake.
  if (Boolean(env.ATTESTER_PRIVATE_KEY) !== Boolean(env.LEDGER_ADDRESS))
    problems.push(`${env.ATTESTER_PRIVATE_KEY ? "LEDGER_ADDRESS" : "ATTESTER_PRIVATE_KEY"} is missing: the ledger needs both ATTESTER_PRIVATE_KEY and LEDGER_ADDRESS.`);
  else if (!env.LEDGER_ADDRESS && !env.ALLOW_NO_LEDGER)
    problems.push("ATTESTER_PRIVATE_KEY and LEDGER_ADDRESS are not set. Set both, or set ALLOW_NO_LEDGER=1 to run without writing to the ledger.");

  // A mistyped own wallet would count our own test calls as outside customers (N12).
  const wallets = env.OWN_WALLETS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const bad = wallets.flatMap((w, i) => (/^0x[0-9a-fA-F]{40}$/.test(w) ? [] : [i + 1]));
  if (bad.length) problems.push(`OWN_WALLETS: entry ${bad.join(", ")} is not a full 0x address. Separate addresses with commas.`);

  if (env.TRUST_PROXY_HOPS > 1) {
    notes.push(`TRUST_PROXY_HOPS=${env.TRUST_PROXY_HOPS} is read as 1: a higher number lets a caller choose the address it is rate limited under.`);
    env.TRUST_PROXY_HOPS = 1;
  }
  if (problems.length) throw new Error(`Invalid environment:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  return { ...env, ownWallets: new Set(wallets.map((w) => w.toLowerCase())), notes };
}

export const networkFor = (env: Pick<Env, "NETWORK_MODE">) =>
  env.NETWORK_MODE === "mainnet" ? ("eip155:8453" as const) : ("eip155:84532" as const);
