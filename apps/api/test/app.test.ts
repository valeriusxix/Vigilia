import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { adviseResponseSchema, quoteResponseSchema, riskResponseSchema } from "@vigilia/shared";
import { AdvisoryError } from "../src/advise/claude";
import { createApp } from "../src/app";
import { buildPaymentMiddleware } from "../src/x402";
import { baseDeps, fakeFacilitator, fakeMarket, NOW, PAY_TO, PAYER, TOKEN, WEEKEND } from "./fixtures";

/** Turn a 402 into a paid retry header, the way a client would. */
function payFor(res: request.Response): string {
  const required = decodePaymentRequiredHeader(res.headers["payment-required"] as string);
  const accepted = required.accepts[0]!;
  return encodePaymentSignatureHeader({
    x402Version: 2,
    accepted,
    resource: required.resource,
    payload: { signature: `0x${"11".repeat(65)}`, authorization: { from: PAYER, to: accepted.payTo, value: accepted.amount, validAfter: "0", validBefore: "9999999999", nonce: `0x${"22".repeat(32)}` } },
  } as never);
}

function paidApp(over: Parameters<typeof baseDeps>[0] = {}) {
  const facilitator = fakeFacilitator();
  const payment = buildPaymentMiddleware({ network: "eip155:84532", payTo: PAY_TO, facilitator, syncOnStart: true });
  const deps = baseDeps({ payment, ...over });
  return { app: createApp(deps), facilitator, deps };
}

describe("free routes", () => {
  it("lists stocks with a feed status", async () => {
    const res = await request(createApp(baseDeps())).get("/v1/stocks").expect(200);
    expect(res.body.stocks).toHaveLength(1);
    expect(res.body.stocks[0].feed.status).toBe("LIVE");
  });

  it("serves openapi and llms.txt", async () => {
    const app = createApp(baseDeps());
    const o = await request(app).get("/openapi.json").expect(200);
    expect(o.body.paths["/v1/quote"]).toBeDefined();
    const l = await request(app).get("/llms.txt").expect(200);
    expect(l.text).toContain("x402");
  });

  it("answers unknown routes with the JSON error shape", async () => {
    const res = await request(createApp(baseDeps())).get("/nope").expect(404);
    expect(res.body).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(typeof res.body.requestId).toBe("string");
  });
});

describe("x402", () => {
  it("asks for payment before a quote", async () => {
    const { app, facilitator } = paidApp();
    const res = await request(app).get(`/v1/quote?token=${TOKEN}`).set("accept", "application/json").expect(402);
    const required = decodePaymentRequiredHeader(res.headers["payment-required"] as string);
    expect(required.accepts[0]!.payTo.toLowerCase()).toBe(PAY_TO);
    expect(required.accepts[0]!.amount).toBe("10000"); // $0.01 in 6-decimal USDC
    expect(facilitator.settled).toBe(0);
  });

  it("rejects bad input with 400 before any payment is asked for", async () => {
    const { app } = paidApp();
    await request(app).get("/v1/quote?token=nope").set("accept", "application/json").expect(400);
    await request(app).post("/v1/risk").send({ token: TOKEN }).expect(400);
  });

  it("settles a good paid quote, records it and queues the attestation", async () => {
    const { app, facilitator, deps } = paidApp();
    const first = await request(app).get(`/v1/quote?token=${TOKEN}`).set("accept", "application/json").expect(402);
    const res = await request(app).get(`/v1/quote?token=${TOKEN}`).set("accept", "application/json").set("PAYMENT-SIGNATURE", payFor(first)).expect(200);
    expect(quoteResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.attestation.status).toBe("pending");
    expect(facilitator.settled).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    const stats = await request(app).get("/v1/stats").expect(200);
    expect(stats.body.totals.external.calls).toBe(1);
    const att = await request(app).get(`/v1/attestations/${res.body.requestId}`).expect(200);
    expect(att.body.responseHash).toBe(res.body.attestation.responseHash);
    void deps;
  });

  it("counts our own wallets apart from external payers (N12)", async () => {
    const { app } = paidApp({ ownWallets: new Set([PAYER]) });
    const first = await request(app).get(`/v1/quote?token=${TOKEN}`).set("accept", "application/json").expect(402);
    await request(app).get(`/v1/quote?token=${TOKEN}`).set("accept", "application/json").set("PAYMENT-SIGNATURE", payFor(first)).expect(200);
    await new Promise((r) => setTimeout(r, 20));
    const stats = await request(app).get("/v1/stats").expect(200);
    expect(stats.body.totals.external.calls).toBe(0);
    expect(stats.body.totals.own.calls).toBe(1);
  });

  it("N9: a failed paid call returns 5xx and never settles", async () => {
    const { app, facilitator } = paidApp({ market: fakeMarket({ at: NOW, failWith: new Error("rpc down") }) });
    const first = await request(app).get(`/v1/quote?token=${TOKEN}`).set("accept", "application/json").expect(402);
    const res = await request(app).get(`/v1/quote?token=${TOKEN}`).set("accept", "application/json").set("PAYMENT-SIGNATURE", payFor(first));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(res.body.error.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(facilitator.settled).toBe(0);
    const stats = await request(app).get("/v1/stats").expect(200);
    expect(stats.body.totals.external.calls).toBe(0);
  });

  it("N9: a failed advisory returns 503 and never settles", async () => {
    const { app, facilitator } = paidApp({ advisor: { advise: async () => { throw new AdvisoryError("refused"); } } });
    const body = { token: TOKEN, amountTokens: "10" };
    const first = await request(app).post("/v1/advise").set("accept", "application/json").send(body).expect(402);
    const res = await request(app).post("/v1/advise").set("accept", "application/json").set("PAYMENT-SIGNATURE", payFor(first)).send(body);
    expect(res.status).toBe(503);
    expect(facilitator.settled).toBe(0);
  });
});

describe("paid routes, payment off", () => {
  it("risk on a weekend shows a frozen price and a liquidation price", async () => {
    const app = createApp(baseDeps({ market: fakeMarket({ at: WEEKEND }), now: () => WEEKEND }));
    const res = await request(app).post("/v1/risk").send({ token: TOKEN, amountTokens: "10", debtUsd: "2000", liquidationLtv: "0.8" }).expect(200);
    const parsed = riskResponseSchema.safeParse(res.body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(res.body.feed.status).toBe("FROZEN");
    expect(res.body.position.liquidationPrice).toBeDefined();
  });

  it("advise adds Claude's read", async () => {
    const res = await request(createApp(baseDeps())).post("/v1/advise").send({ token: TOKEN, amountTokens: "10" }).expect(200);
    const parsed = adviseResponseSchema.safeParse(res.body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it("unknown token is a 404", async () => {
    const res = await request(createApp(baseDeps())).get(`/v1/quote?token=0x${"99".repeat(20)}`).expect(404);
    expect(res.body.error.code).toBe("UNKNOWN_TOKEN");
  });
});
