// Numbers that would give a meaningless answer are refused before a payment is ever asked for.
import { describe, expect, it } from "vitest";
import { answerKeySchema, POSITION_LIMITS, positionInputSchema } from "../src/schemas";

const token = `0x${"ab".repeat(20)}`;
const ok = (v: Record<string, unknown>) => positionInputSchema.safeParse({ token, ...v }).success;

describe("position limits", () => {
  it("accepts ordinary positions, fractions included", () => {
    expect(ok({ amountTokens: "0.25" })).toBe(true);
    expect(ok({ amountTokens: "50", debtUsd: "4000", liquidationLtv: "0.7", borrowAprPct: "8.5", entryPrice: "150" })).toBe(true);
    expect(ok({ amountTokens: String(POSITION_LIMITS.amountTokens) })).toBe(true);
  });

  it("refuses amounts outside the range, and strings longer than any real number", () => {
    expect(ok({ amountTokens: "0.0000001" })).toBe(false);
    expect(ok({ amountTokens: "1000000001" })).toBe(false);
    expect(ok({ amountTokens: "9".repeat(400) })).toBe(false);
    expect(ok({ amountTokens: `1.${"0".repeat(60)}` })).toBe(false);
    expect(ok({ amountTokens: "5", debtUsd: "1000000000001", liquidationLtv: "0.7" })).toBe(false);
    expect(ok({ amountTokens: "5", debtUsd: "10", liquidationLtv: "0.0001" })).toBe(false);
  });

  it("refuses a debt that no price of the token could ever cover", () => {
    expect(ok({ amountTokens: "0.000001", debtUsd: "1000000", liquidationLtv: "0.7" })).toBe(false);
  });
});

describe("answer keys", () => {
  it("must be long, and plain enough for a header", () => {
    expect(answerKeySchema.safeParse("a".repeat(43)).success).toBe(true);
    for (const bad of ["", "a".repeat(31), "a".repeat(129), `${"a".repeat(40)}\n`, `${"a".repeat(40)} x`]) expect(answerKeySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});
