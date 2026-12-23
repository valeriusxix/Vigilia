// Values shared by the API, the web app, the agent demo and the contract.

export const CHAIN_IDS = { base: 8453, baseSepolia: 84532 } as const;
export const CAIP2 = { base: "eip155:8453", baseSepolia: "eip155:84532" } as const;

/** Order must match `VigiliaLedger.FeedStatus`. */
export const FEED_STATUSES = ["LIVE", "FROZEN", "STALE", "PAUSED"] as const;
export type FeedStatus = (typeof FEED_STATUSES)[number];

/** Order must match `VigiliaLedger.RiskBand`. */
export const RISK_BANDS = ["UNKNOWN", "LOW", "MODERATE", "HIGH", "SEVERE"] as const;
export type RiskBand = (typeof RISK_BANDS)[number];

export const ROUTES = {
  quote: { id: 1, method: "GET", path: "/v1/quote", price: "$0.01", priceUsd: 0.01 },
  risk: { id: 2, method: "POST", path: "/v1/risk", price: "$0.03", priceUsd: 0.03 },
  advise: { id: 3, method: "POST", path: "/v1/advise", price: "$0.10", priceUsd: 0.1 },
  // Route id 4 is reserved in VigiliaLedger for /v1/portfolio, which is not built.
} as const;
export type RouteName = keyof typeof ROUTES;

/** The ledger always lives on Base Sepolia, whichever network payments settle on. */
export const LEDGER_CHAIN_ID = CHAIN_IDS.baseSepolia;
/**
 * Every VigiliaLedger this project has written to, newest last. The site looks records up in
 * these contracts only, so a redeploy adds a line here and older records keep verifying.
 */
export const KNOWN_LEDGERS = ["0xE3bb12f247054547F4EEe793C3Ce94DB7526135e"] as const satisfies readonly `0x${string}`[];

/** Circle's USDC per payment network. A payment in any other token is refused by the site. */
export const USDC = {
  "eip155:8453": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "eip155:84532": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
} as const;

/** How long a signed payment stays valid. Long enough for an advisory, short enough that a failed one soon expires. */
export const PAYMENT_TIMEOUT_SECONDS = 120;

/** Header that carries the secret which opens a stored answer. See `answerKeySchema`. */
export const ANSWER_KEY_HEADER = "X-Answer-Key";

export const FLAG_CODES = [
  "FEED_FROZEN",
  "FEED_STALE",
  "FEED_PAUSED",
  "MULTIPLIER_CHANGE_SCHEDULED",
  "LOW_HISTORY",
  "NEAR_LIQUIDATION",
  "LIQUIDATABLE_NOW",
  "SEQUENCER_DOWN",
] as const;
export type FlagCode = (typeof FLAG_CODES)[number];

/** Chainlink tokenized-equity feeds report 8 decimals (AGENT.md N2). */
export const FEED_DECIMALS = 8;
/** B20 multipliers are WAD-scaled. */
export const WAD = 10n ** 18n;
