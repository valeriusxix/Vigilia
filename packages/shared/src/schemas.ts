import { z } from "zod";
import { FEED_STATUSES, FLAG_CODES, RISK_BANDS } from "./constants";

export const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 20-byte address")
  .transform((s) => s.toLowerCase() as `0x${string}`);

/** Positive decimal string, e.g. "12.5". No exponents, no signs. */
const decimalString = z.string().regex(/^\d+(\.\d+)?$/, "must be a plain decimal string like \"12.5\"");
const positiveDecimal = decimalString.refine((s) => Number(s) > 0, "must be greater than 0");

export const positionInputSchema = z
  .object({
    token: addressSchema,
    amountTokens: positiveDecimal,
    entryPrice: positiveDecimal.optional(),
    debtUsd: positiveDecimal.optional(),
    liquidationLtv: decimalString
      .refine((s) => Number(s) > 0 && Number(s) < 1, "must be between 0 and 1 (exclusive)")
      .optional(),
    borrowAprPct: decimalString.optional(),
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
});
export type StockListItem = z.infer<typeof stockListItemSchema>;

export const errorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
  requestId: z.string(),
});
