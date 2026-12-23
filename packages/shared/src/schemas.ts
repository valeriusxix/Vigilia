import { z } from "zod";
import { FEED_STATUSES, FLAG_CODES, RISK_BANDS } from "./constants";

// zod tries `new Function` to see whether it may generate code. The site's Content-Security-Policy
// never allows that, so in a browser zod is told not to try. The checks themselves are the same.
if ("document" in globalThis) z.config({ jitless: true });

export const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 20-byte address")
  .transform((s) => s.toLowerCase() as `0x${string}`);

/** Plain decimal string, e.g. "12.5". No exponents, no signs. */
const decimalString = z
  .string()
  .max(40, "at most 40 characters")
  .regex(/^\d+(\.\d+)?$/, "must be a plain decimal string like \"12.5\"");

/** A decimal string with at most `dp` decimal places and a value in [min, max] (`min` exclusive when `minExclusive`). */
function boundedDecimal(opts: { dp: number; max: number; min?: number; minExclusive?: boolean }) {
  const { dp, max, min = 0, minExclusive = true } = opts;
  return decimalString
    .refine((s) => (s.split(".")[1] ?? "").length <= dp, `at most ${dp} decimal places`)
    .refine((s) => (minExclusive ? Number(s) > min : Number(s) >= min), minExclusive ? `must be greater than ${min}` : `must be at least ${min}`)
    .refine((s) => Number(s) <= max, `must be at most ${max.toLocaleString("en-US")}`);
}

/** Bounds that keep every number the engine returns in a sane range (checked before any payment is asked for). */
export const POSITION_LIMITS = {
  minAmountTokens: 1e-6,
  amountTokens: 1e9,
  entryPrice: 1e9,
  debtUsd: 1e12,
  borrowAprPct: 1000,
  minLiquidationLtv: 0.01,
  /** debtUsd / (amountTokens × liquidationLtv): past this the debt or the amount is a typing mistake. */
  liquidationPrice: 1e9,
} as const;

export const positionInputSchema = z
  .object({
    token: addressSchema,
    amountTokens: boundedDecimal({ dp: 18, min: POSITION_LIMITS.minAmountTokens, minExclusive: false, max: POSITION_LIMITS.amountTokens }),
    entryPrice: boundedDecimal({ dp: 8, max: POSITION_LIMITS.entryPrice }).optional(),
    debtUsd: boundedDecimal({ dp: 6, max: POSITION_LIMITS.debtUsd }).optional(),
    // A tiny LTV puts the liquidation price near infinity, which fails after the paid work is done.
    liquidationLtv: decimalString
      .refine((s) => (s.split(".")[1] ?? "").length <= 4, "at most 4 decimal places")
      .refine((s) => Number(s) >= POSITION_LIMITS.minLiquidationLtv && Number(s) < 1, "must be at least 0.01 and below 1")
      .optional(),
    borrowAprPct: boundedDecimal({ dp: 4, max: POSITION_LIMITS.borrowAprPct, minExclusive: false }).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.debtUsd !== undefined && v.liquidationLtv === undefined) {
      ctx.addIssue({ code: "custom", path: ["liquidationLtv"], message: "required when debtUsd is set" });
    } else if (v.debtUsd !== undefined && Number(v.debtUsd) / (Number(v.amountTokens) * Number(v.liquidationLtv)) > POSITION_LIMITS.liquidationPrice) {
      ctx.addIssue({ code: "custom", path: ["debtUsd"], message: "is too large for this many tokens; check both numbers" });
    }
  });
export type PositionInput = z.infer<typeof positionInputSchema>;

export const quoteQuerySchema = z.object({ token: addressSchema }).strict();

export const feedStatusSchema = z.enum(FEED_STATUSES);
export const riskBandSchema = z.enum(RISK_BANDS);
export const flagSchema = z.object({ code: z.enum(FLAG_CODES), text: z.string() });
export type Flag = z.infer<typeof flagSchema>;

export const feedBlockSchema = z.object({
  status: feedStatusSchema,
  answer: z.string(),
  price: z.string(),
  updatedAt: z.string(),
  ageSeconds: z.number(),
  nextExpectedLiveAt: z.string().nullable(),
});
export type FeedBlock = z.infer<typeof feedBlockSchema>;

export const gapRiskSchema = z.object({
  sigmaHourly: z.number().nullable(),
  hoursToReopen: z.number(),
  kappa: z.number(),
  sigmaGap: z.number().nullable(),
  move95Pct: z.number().nullable(),
  band: riskBandSchema,
  observedGapSigma: z.number().nullable(),
});

export const positionBlockSchema = z.object({
  valueUsd: z.string(),
  shares: z.string(),
  pnlUsd: z.string().optional(),
  ltv: z.number().optional(),
  liquidationPrice: z.string().optional(),
  distancePct: z.number().optional(),
  breachProbability: z.number().nullable().optional(),
  carryToReopenUsd: z.string().optional(),
  drawdown95Usd: z.string().optional(),
  liquidatableNow: z.boolean(),
});

export const advisorySchema = z.object({
  headline: z.string().max(90),
  summary: z.string().max(400),
  watchItems: z.array(z.string().max(120)).max(3),
  whatWouldChangeThis: z.string().max(200),
  model: z.string(),
});
export type Advisory = z.infer<typeof advisorySchema>;

/**
 * The secret that opens one stored answer. A client may send its own (32 random bytes as base64url
 * or hex, new for every call); otherwise the API makes one. Only its SHA-256 is stored.
 */
export const answerKeySchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, "must be 32 to 128 letters, digits, - or _, random and new for each call");

export const attestationRefSchema = z.object({
  requestId: z.string(),
  responseHash: z.string(),
  /** "off": this server is not writing to the ledger right now. */
  status: z.enum(["pending", "confirmed", "failed", "off"]),
  chainId: z.number(),
  txHash: z.string().optional(),
  blockNumber: z.number().optional(),
  /** Opens this answer again (GET /v1/answer). Not part of the hash and never on the ledger: keep it private. */
  answerKey: z.string().optional(),
});

export const tokenRefSchema = z.object({ address: z.string(), ticker: z.string(), name: z.string() });

export const quoteResponseSchema = z.object({
  requestId: z.string(),
  /** 32 random bytes, hashed with the answer, so nobody can work out an answer by guessing at its public hash. */
  salt: z.string(),
  product: z.string(),
  asOf: z.string(),
  token: tokenRefSchema,
  feed: feedBlockSchema,
  multiplier: z.string(),
  sharePrice: z.string(),
  gapRisk: gapRiskSchema,
  flags: z.array(flagSchema),
  warnings: z.array(z.string()),
  disclaimer: z.string(),
  attestation: attestationRefSchema.optional(),
});
export type QuoteResponse = z.infer<typeof quoteResponseSchema>;

export const riskResponseSchema = quoteResponseSchema.extend({ position: positionBlockSchema });
export type RiskResponse = z.infer<typeof riskResponseSchema>;

export const adviseResponseSchema = riskResponseSchema.extend({ advisory: advisorySchema });
export type AdviseResponse = z.infer<typeof adviseResponseSchema>;

export const stockListItemSchema = z.object({
  address: z.string(),
  ticker: z.string(),
  name: z.string(),
  multiplier: z.string(),
  feed: feedBlockSchema.nullable(),
  /** Set when the token has a feed but it could not be read just now (feed is then null). */
  feedError: z.string().optional(),
  /** Set when one of the price checks could not run, so the status is less certain than usual. */
  warnings: z.array(z.string()).optional(),
});
export type StockListItem = z.infer<typeof stockListItemSchema>;

export const errorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
  requestId: z.string(),
});
