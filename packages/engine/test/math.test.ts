import { describe, expect, it } from "vitest";
import { normalCdf } from "../src/normal";
import { formatScaled, parseDecimal } from "../src/decimal";
import { multiplierString, priceString, sharePriceString } from "../src/quote";

describe("normal CDF", () => {
  it("matches known values", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.96)).toBeCloseTo(0.975002, 5);
    expect(normalCdf(-1)).toBeCloseTo(0.158655, 5);
    expect(normalCdf(-3)).toBeCloseTo(0.0013499, 6);
    expect(normalCdf(2.5758)).toBeCloseTo(0.995, 4);
    expect(normalCdf(-Infinity)).toBe(0);
  });
});

describe("fixed-point helpers", () => {
  it("parses and formats decimals with half-up rounding", () => {
    expect(parseDecimal("12.5", 8)).toBe(1250000000n);
    expect(parseDecimal("0.000000019", 8)).toBe(1n); // truncates
    expect(formatScaled(18452000000n, 8, 2)).toBe("184.52");
    expect(formatScaled(12345n, 2, 1)).toBe("123.5");
    expect(formatScaled(12344n, 2, 1)).toBe("123.4");
    expect(formatScaled(5n, 3, 2)).toBe("0.01");
    expect(formatScaled(-250n, 2, 2)).toBe("-2.50");
  });
  it("rejects exponents and signs", () => {
    expect(() => parseDecimal("1e3", 8)).toThrow();
    expect(() => parseDecimal("-1", 8)).toThrow();
  });
});

describe("quote math with the WAD multiplier (N2)", () => {
  it("one token is not always one share", () => {
    const q = { answer: 18452000000n, decimals: 8, multiplierWad: 1_050_000_000_000_000_000n };
    expect(priceString(q)).toBe("184.52");
    expect(multiplierString(q.multiplierWad)).toBe("1.050000000000000000");
    expect(sharePriceString(q)).toBe("175.73");
  });
  it("multiplier of exactly 1", () => {
    const q = { answer: 18452000000n, decimals: 8, multiplierWad: 10n ** 18n };
    expect(sharePriceString(q)).toBe("184.52");
  });
});
