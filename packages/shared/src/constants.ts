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
  portfolio: { id: 4, method: "GET", path: "/v1/portfolio", price: "$0.05", priceUsd: 0.05 },
} as const;
export type RouteName = keyof typeof ROUTES;

export const FLAG_CODES = [
  "FEED_FROZEN",
  "FEED_STALE",
  "FEED_PAUSED",
  "MULTIPLIER_CHANGE_SCHEDULED",
  "LOW_HISTORY",
  "NEAR_LIQUIDATION",
  "SEQUENCER_DOWN",
] as const;
export type FlagCode = (typeof FLAG_CODES)[number];

/** Chainlink tokenized-equity feeds report 8 decimals (AGENT.md N2). */
export const FEED_DECIMALS = 8;
/** B20 multipliers are WAD-scaled. */
export const WAD = 10n ** 18n;

export const LAUNCH_SET = ["AAPL", "AMZN", "GOOGL", "META", "MSFT", "NVDA", "TSLA"] as const;
