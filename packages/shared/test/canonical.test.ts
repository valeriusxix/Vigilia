import { describe, expect, it } from "vitest";
import { keccak256, stringToBytes } from "viem";
import { canonicalResponseJson, requestIdHash, responseHash } from "../src/canonical";
import { positionInputSchema } from "../src/schemas";

describe("RFC 8785 response hashing", () => {
  it("ignores key order and drops the attestation field", () => {
    const a = { b: 1, a: { y: "2", x: [3, 1] }, attestation: { status: "pending" } };
    const b = { a: { x: [3, 1], y: "2" }, b: 1 };
    expect(canonicalResponseJson(a)).toBe('{"a":{"x":[3,1],"y":"2"},"b":1}');
    expect(responseHash(a)).toBe(responseHash(b));
    expect(responseHash(a)).toBe(keccak256(stringToBytes('{"a":{"x":[3,1],"y":"2"},"b":1}')));
  });

  it("hashes request ids as UTF-8 strings", () => {
    const id = "6f0c1c3e-7d0e-4b36-9a8e-1d2b7f1a0c55";
    expect(requestIdHash(id)).toBe(keccak256(stringToBytes(id)));
  });
});

describe("position input validation", () => {
  const token = "0x" + "ab".repeat(20);
  it("accepts a valid position and lowercases the address", () => {
    const r = positionInputSchema.parse({ token: token.toUpperCase().replace("0X", "0x"), amountTokens: "50" });
    expect(r.token).toBe(token);
  });
  it("rejects unknown fields, bad numbers and debt without an LTV", () => {
    expect(positionInputSchema.safeParse({ token, amountTokens: "50", leverage: "3" }).success).toBe(false);
    expect(positionInputSchema.safeParse({ token, amountTokens: "0" }).success).toBe(false);
    expect(positionInputSchema.safeParse({ token, amountTokens: "1e3" }).success).toBe(false);
    expect(positionInputSchema.safeParse({ token, amountTokens: "5", debtUsd: "100" }).success).toBe(false);
    expect(positionInputSchema.safeParse({ token, amountTokens: "5", debtUsd: "100", liquidationLtv: "1.2" }).success).toBe(false);
  });
});
