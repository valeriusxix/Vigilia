// A real x402 client (the same one the agent demo uses) signs an EIP-3009 payment
// against the real server middleware. Only the facilitator is faked, so nothing hits a chain.
import type { AddressInfo } from "node:net";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { buildPaymentMiddleware } from "../src/x402";
import { baseDeps, fakeFacilitator, PAY_TO, TOKEN } from "./fixtures";

const facilitator = fakeFacilitator();
let base = "";
let close: () => void = () => {};

beforeAll(async () => {
  const payment = buildPaymentMiddleware({ network: "eip155:84532", payTo: PAY_TO, facilitator });
  const server = createApp(baseDeps({ payment })).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

describe("x402 end to end", () => {
  it("a wallet pays for a risk check and gets the answer", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const pay = wrapFetchWithPayment(fetch, new x402Client().register("eip155:*", new ExactEvmScheme(account)));
    const res = await pay(`${base}/v1/risk`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token: TOKEN, amountTokens: "5" }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { position: { valueUsd: string }; attestation: { requestId: string } };
    expect(Number(json.position.valueUsd)).toBeGreaterThan(0);
    expect(res.headers.get("payment-response")).toBeTruthy();
    expect(facilitator.settled).toBe(1);
  });
});
