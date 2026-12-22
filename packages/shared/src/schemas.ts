import { z } from "zod";
import { FEED_STATUSES, FLAG_CODES, RISK_BANDS } from "./constants";

export const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 20-byte address")
  .transform((s) => s.toLowerCase() as `0x${string}`);

/** Plain decimal string, e.g. "12.5". No exponents, no signs. */
const decimalString = z.string().regex(/^\d+(\.\d+)?$/, "must be a plain decimal string like \"12.5\"");

/** A decimal string with at most `dp` decimal places and a value in [min, max] (`min` exclusive when `minExclusive`). */
function boundedDecimal(opts: { dp: number; max: number; min?: number; minExclusive?: boolean }) {
  const { dp, max, min = 0, minExclusive = true } = opts;
  return decimalString
    .refine((s) => (s.split(".")[1] ?? "").length <= dp, `at most ${dp} decimal places`)
    .refine((s) => (minExclusive ? Number(s) > min : Number(s) >= min), minExclusive ? `must be greater than ${min}` : `must be at least ${min}`)
    .refine((s) => Number(s) <= max, `must be at most ${max.toLocaleString("en-US")}`);
}

/** Upper bounds keep every number the engine returns in a sane range. */
export const POSITION_LIMITS = {
  amountTokens: 1e12,
  entryPrice: 1e9,
  debtUsd: 1e15,
  borrowAprPct: 1000,
  minLiquidationLtv: 0.01,
} as const;

export const positionInputSchema = z
  .object({
    token: addressSchema,
    amountTokens: boundedDecimal({ dp: 18, max: POSITION_LIMITS.amountTokens }),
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

export const attestationRefSchema = z.object({
  requestId: z.string(),
  responseHash: z.string(),
  status: z.enum(["pending", "confirmed", "failed"]),
  chainId: z.number(),
  txHash: z.string().optional(),
  blockNumber: z.number().optional(),
});

export const tokenRefSchema = z.object({ address: z.string(), ticker: z.string(), name: z.string() });

export const quoteResponseSchema = z.object({
  requestId: z.string(),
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
});
export type StockListItem = z.infer<typeof stockListItemSchema>;

export const errorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
  requestId: z.string(),
});
