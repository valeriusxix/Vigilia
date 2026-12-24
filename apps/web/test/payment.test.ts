// The wallet only ever opens for the payment the visitor was shown.
import { CAIP2, ROUTES, USDC } from "@vigilia/shared/constants";
import { describe, expect, it } from "vitest";
import { checkSigning, checkTerms, priceAtomic, TermsError, type Terms } from "../src/lib/paymentCheck";

const NETWORK = CAIP2.baseSepolia;
const CHAIN = 84532;
const PAYER = `0x${"11".repeat(20)}` as const;
const PAY_TO = `0x${"22".repeat(20)}` as const;
const OTHER = `0x${"33".repeat(20)}` as const;
const NOW = 1_800_000_000;
const terms: Terms = { amountAtomic: "100000", amountUsd: 0.1, payTo: PAY_TO, asset: USDC[NETWORK], network: NETWORK };

describe("the terms the API sends", () => {
  it("knows each published price", () => {
    expect(priceAtomic("/v1/quote?token=0x1")).toBe(String(ROUTES.quote.priceUsd * 1e6));
    expect(priceAtomic("/v1/advise")).toBe("100000");
    expect(priceAtomic("/v1/other")).toBeNull();
  });

  it("are shown only when network, token and price are the published ones", () => {
    expect(() => checkTerms(terms, "/v1/advise", NETWORK)).not.toThrow();
    expect(() => checkTerms({ ...terms, network: CAIP2.base }, "/v1/advise", NETWORK)).toThrow(TermsError);
    expect(() => checkTerms({ ...terms, asset: OTHER }, "/v1/advise", NETWORK)).toThrow(/USDC/);
    expect(() => checkTerms({ ...terms, amountAtomic: "100001" }, "/v1/advise", NETWORK)).toThrow(/price/);
    expect(() => checkTerms(terms, "/v1/risk", NETWORK)).toThrow(/price/);
  });
});

describe("what the wallet is asked to sign", () => {
  const request = (over: { domain?: object; message?: object; primaryType?: string } = {}) => ({
    primaryType: over.primaryType ?? "TransferWithAuthorization",
    domain: { name: "USDC", version: "2", chainId: CHAIN, verifyingContract: USDC[NETWORK], ...over.domain },
    message: { from: PAYER, to: PAY_TO, value: "100000", validAfter: "0", validBefore: String(NOW + 120), nonce: `0x${"ab".repeat(32)}`, ...over.message },
  });
  const check = (over?: Parameters<typeof request>[0]) => checkSigning(request(over), terms, PAYER, CHAIN, NOW);

  it("passes when it is the payment that was confirmed, and is remembered for later", () => {
    expect(check()).toEqual({ payer: PAYER, nonce: `0x${"ab".repeat(32)}`, validBefore: NOW + 120, asset: USDC[NETWORK] });
    expect(() => check({ message: { value: 100000n, to: PAY_TO.toUpperCase().replace("0X", "0x") } })).not.toThrow();
  });

  it("is refused when any part changed after the visitor said yes", () => {
    expect(() => check({ message: { to: OTHER } })).toThrow(/recipient/);
    expect(() => check({ message: { value: "5000000" } })).toThrow(/amount/);
    expect(() => check({ message: { from: OTHER } })).toThrow(/paying wallet/);
    expect(() => check({ domain: { verifyingContract: OTHER } })).toThrow(/token/);
    expect(() => check({ domain: { chainId: 8453 } })).toThrow(/network/);
    expect(() => check({ primaryType: "Permit" })).toThrow(/kind of payment/);
    expect(() => check({ message: { validBefore: String(NOW + 86_400) } })).toThrow(/stays valid/);
    expect(() => check({ message: { validBefore: undefined } })).toThrow(/stays valid/);
  });
});
