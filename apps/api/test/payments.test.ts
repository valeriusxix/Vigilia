// One payment buys one piece of work, and nobody is told "not charged" unless that is so.
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import type { FacilitatorClient } from "@x402/core/server";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdvisoryError, type Advisor } from "../src/advise/claude";
import { createApp } from "../src/app";
import { stats } from "../src/db";
import { describePayment, PaymentDesk, type PaymentChain } from "../src/payments";
import { certainlyNotCharged } from "../src/x402";
import { baseDeps, captureLog, fakeFacilitator, fakeMarket, newNonce, okAdvisor, paidBy, PAYER, payFor, TOKEN } from "./fixtures";

const BODY = { token: TOKEN, amountTokens: "10" };
const KEY = "k".repeat(43);
type Path = "/v1/risk" | "/v1/advise";

function setup(over: Parameters<typeof baseDeps>[0] = {}, desk: Parameters<typeof baseDeps>[1] = {}, facilitator = fakeFacilitator()) {
  const deps = baseDeps({ payment: paidBy(facilitator), ...over }, desk);
  const app = createApp(deps);
  const terms = (path: Path = "/v1/advise") => request(app).post(path).set("accept", "application/json").send(BODY);
  const call = (signature: string, path: Path = "/v1/advise", headers: Record<string, string> = {}) =>
    request(app).post(path).set({ accept: "application/json", "PAYMENT-SIGNATURE": signature, ...headers }).send(BODY);
  return { app, deps, facilitator, terms, call };
}

/** An advisor that waits until told to finish, and counts what it was asked. */
function slowAdvisor() {
  let finish = () => {};
  const gate = new Promise<void>((r) => (finish = r));
  const advisor: Advisor & { calls: number } = {
    calls: 0,
    async advise(risk) {
      this.calls++;
      await gate;
      return okAdvisor.advise(risk);
    },
  };
  return { advisor, finish };
}
function failingAdvisor() {
  const advisor: Advisor & { calls: number } = {
    calls: 0,
    async advise() {
      this.calls++;
      throw new AdvisoryError("no");
    },
  };
  return advisor;
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
};

describe("one payment, one advisory", () => {
  it("a payment already in use is refused, and the first request still finishes", async () => {
    const { advisor, finish } = slowAdvisor();
    const { terms, call, facilitator } = setup({ advisor });
    const paid = payFor(await terms().expect(402));
    const first = call(paid).then((r) => r);
    await until(() => advisor.calls === 1);

    for (let i = 0; i < 3; i++) {
      const again = await call(paid).expect(409);
      expect(again.body.error.code).toBe("PAYER_BUSY");
      expect(again.headers["payment-required"]).toBeUndefined();
    }
    finish();
    expect((await first).status).toBe(200);
    expect(advisor.calls).toBe(1);
    expect(facilitator.settled).toBe(1);
  });

  it("a payer runs one check at a time, even with several payments", async () => {
    const { advisor, finish } = slowAdvisor();
    const { terms, call } = setup({ advisor });
    const t = await terms().expect(402);
    const first = call(payFor(t)).then((r) => r);
    await until(() => advisor.calls === 1);
    await call(payFor(t)).expect(409);
    finish();
    await first;
    await call(payFor(t)).expect(200);
  });

  it("another payer is not held up", async () => {
    const { advisor, finish } = slowAdvisor();
    const { terms, call } = setup({ advisor });
    const t = await terms().expect(402);
    const first = call(payFor(t)).then((r) => r);
    await until(() => advisor.calls === 1);
    const other = call(payFor(t, { from: `0x${"55".repeat(20)}` })).then((r) => r);
    await until(() => advisor.calls === 2);
    finish();
    expect((await first).status).toBe(200);
    expect((await other).status).toBe(200);
  });

  it("a payment that was collected can't be used again", async () => {
    const advisor = { calls: 0, async advise(r: never) { this.calls++; return okAdvisor.advise(r); } };
    const { terms, call, facilitator } = setup({ advisor });
    const paid = payFor(await terms().expect(402));
    await call(paid).expect(200);
    const again = await call(paid).expect(409);
    expect(again.body.error.code).toBe("PAYMENT_ALREADY_USED");
    expect(advisor.calls).toBe(1);
    expect(facilitator.settled).toBe(1);
  });

  it("paid routes have a rate limit of their own, answered in the usual shape", async () => {
    const { terms } = setup();
    for (let i = 0; i < 60; i++) await terms("/v1/risk").expect(402);
    const res = await terms("/v1/risk").expect(429);
    expect(res.body.error.code).toBe("RATE_LIMITED");
  });
});

describe("failed tries run out", () => {
  it("one payment gets two tries", async () => {
    const advisor = failingAdvisor();
    const { terms, call, facilitator } = setup({ advisor });
    const paid = payFor(await terms().expect(402));
    await call(paid).expect(503);
    await call(paid).expect(503);
    const third = await call(paid).expect(429);
    expect(third.body.error.code).toBe("PAYMENT_RETRY_LIMIT");
    expect(advisor.calls).toBe(2);
    expect(facilitator.settled).toBe(0);
  });

  it("new payments don't reset the count of unpaid advisories, and risk checks still work", async () => {
    const advisor = failingAdvisor();
    const { terms, call } = setup({ advisor });
    const t = await terms().expect(402);
    for (let i = 0; i < 3; i++) await call(payFor(t)).expect(503);
    const res = await call(payFor(t)).expect(429);
    expect(res.body.error.code).toBe("ADVISORY_RETRY_LIMIT");
    expect(advisor.calls).toBe(3);
    await call(payFor(await terms("/v1/risk").expect(402)), "/v1/risk").expect(200);
  });

  it("a failure that never reached Claude doesn't count against the payer's advisories", async () => {
    const advisor = failingAdvisor();
    const { terms, call, deps } = setup({ advisor, market: fakeMarket({ at: new Date(), failWith: new Error("rpc down") }) });
    const t = await terms().expect(402);
    for (let i = 0; i < 4; i++) await call(payFor(t)).expect(502);
    expect(advisor.calls).toBe(0);
    expect(deps.desk.advisoriesLeft()).toBe(100);
  });

  it("stops at the daily limit before asking for a payment, failed calls included", async () => {
    const { terms, call } = setup({ advisor: failingAdvisor() }, { advisoryDailyLimit: 2 });
    const t = await terms().expect(402);
    await call(payFor(t)).expect(503);
    await call(payFor(t)).expect(503);
    const res = await terms().expect(503);
    expect(res.headers["payment-required"]).toBeUndefined();
    expect(res.body.error.message).toMatch(/not charged/);
    await terms("/v1/risk").expect(402);
  });

  it("one wallet can't use up everyone's day", async () => {
    const { terms, call } = setup({}, { advisoryDailyLimitPerPayer: 2 });
    const t = await terms().expect(402);
    await call(payFor(t)).expect(200);
    await call(payFor(t)).expect(200);
    expect((await call(payFor(t)).expect(429)).body.error.code).toBe("ADVISORY_DAILY_LIMIT");
    await call(payFor(t, { from: `0x${"66".repeat(20)}` })).expect(200);
  });

  it("asks for payments that last two minutes and refuses one signed to last for good", async () => {
    const { terms, call, facilitator } = setup();
    const t = await terms().expect(402);
    const required = JSON.parse(Buffer.from(t.headers["payment-required"] as string, "base64").toString()) as { accepts: { maxTimeoutSeconds: number }[] };
    expect(required.accepts[0]!.maxTimeoutSeconds).toBe(120);
    const res = await call(payFor(t, { validBefore: Math.floor(Date.now() / 1000) + 86_400 })).expect(400);
    expect(res.body.error.code).toBe("PAYMENT_VALID_TOO_LONG");
    expect(facilitator.settled).toBe(0);
  });

  it("numbers that give no finite result fail before Claude is called", async () => {
    const advisor = failingAdvisor();
    const market = fakeMarket();
    const good = market.snapshot.bind(market);
    market.snapshot = async (t, n) => ({ ...(await good(t, n)), answer: 10n ** 400n });
    const { terms, call } = setup({ advisor, market });
    const res = await call(payFor(await terms().expect(402))).expect(400);
    expect(res.body.error.code).toBe("OUT_OF_RANGE");
    expect(advisor.calls).toBe(0);
  });

  it("refuses the call when the payment can't be written down", async () => {
    const { terms, call, deps, facilitator } = setup();
    const t = await terms().expect(402);
    vi.spyOn(deps.desk, "claim").mockImplementation(() => {
      throw new Error("disk full");
    });
    const res = await call(payFor(t)).expect(503);
    expect(res.body.error.code).toBe("PAYMENTS_UNAVAILABLE");
    expect(facilitator.settled).toBe(0);
  });
});

describe("naming a payment", () => {
  const auth = { from: PAYER, to: PAYER, value: "1", validAfter: "0", validBefore: "100", nonce: `0x${"aB".repeat(32)}` };
  it("goes by payer and nonce, however the payment is written", () => {
    const a = describePayment("eip155:84532", { signature: "0x01", authorization: auth });
    const b = describePayment("eip155:84532", { signature: "0x02", authorization: { ...auth, from: PAYER.toUpperCase().replace("0X", "0x"), nonce: auth.nonce.toLowerCase() } });
    expect(a.key).toBe(b.key);
    expect(a).toMatchObject({ payer: PAYER, validBefore: 100 });
    expect(describePayment("eip155:8453", { signature: "0x01", authorization: auth }).key).not.toBe(a.key);
  });
  it("falls back to everything but the signature", () => {
    expect(describePayment("n", { signature: "0x01", x: 1 }).key).toBe(describePayment("n", { signature: "0x02", x: 1 }).key);
  });
});

describe("a payment whose payer can't be read", () => {
  it("still does one piece of work at a time", () => {
    const { desk } = baseDeps();
    const p = { key: "k", payer: null, nonce: null, validBefore: null, asset: "0xa", network: "n", amount: "1" };
    const first = { requestId: "a", route: "risk" as const };
    expect(desk.claim(first, p)).toBeNull();
    expect(desk.claim({ requestId: "b", route: "risk" }, p)?.code).toBe("PAYER_BUSY");
    desk.release(first);
    expect(desk.claim({ requestId: "c", route: "risk" }, p)).toBeNull();
  });
});

describe("the books match the money", () => {
  it("a caller who hangs up is still recorded, and can fetch the answer with their key", async () => {
    const { advisor, finish } = slowAdvisor();
    const { app, terms, deps } = setup({ advisor });
    const paid = payFor(await terms().expect(402));
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    const req = httpRequest({
      port: (server.address() as AddressInfo).port,
      method: "POST",
      path: "/v1/advise",
      headers: { "content-type": "application/json", accept: "application/json", "PAYMENT-SIGNATURE": paid, "X-Answer-Key": KEY },
    });
    req.on("error", () => {});
    req.end(JSON.stringify(BODY));
    await until(() => advisor.calls === 1);
    req.destroy();
    await new Promise((r) => setTimeout(r, 20));
    finish();
    await until(() => stats(deps.db).totals.external.calls === 1);

    const res = await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(200);
    expect(res.body.advisory.headline).toBeTruthy();
    expect(res.body.attestation.answerKey).toBe(KEY);
    expect(res.headers["cache-control"]).toContain("no-store");
    server.close();
  });

  const timeout: FacilitatorClient["settle"] = async () => {
    throw new Error("The operation timed out");
  };
  const chain = (used: boolean | "down"): PaymentChain => ({
    async authorizationUsed() {
      if (used === "down") throw new Error("rpc down");
      return used;
    },
    async findTransaction() {
      return `0x${"cd".repeat(32)}`;
    },
  });

  it("a payment service that times out is reported as unknown, never as free", async () => {
    const { app, terms, call } = setup({}, {}, fakeFacilitator({ settle: timeout }));
    const paid = payFor(await terms().expect(402));
    const res = await call(paid, "/v1/advise", { "X-Answer-Key": KEY }).expect(502);
    expect(res.body.error.code).toBe("PAYMENT_UNCONFIRMED");
    expect(res.body.error.message).not.toMatch(/not charged/i);
    expect((await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(409)).body.error.code).toBe("PAYMENT_UNCONFIRMED");
    expect((await call(paid).expect(409)).body.error.code).toBe("PAYMENT_ALREADY_USED");
    // Not on the public list until it is paid for.
    expect((await request(app).get("/v1/attestations").expect(200)).body.attestations).toHaveLength(0);
  });

  it("asks the chain, and releases the answer when the money did move", async () => {
    const { app, deps, terms, call } = setup({}, { chain: chain(true) }, fakeFacilitator({ settle: timeout }));
    await call(payFor(await terms().expect(402)), "/v1/advise", { "X-Answer-Key": KEY }).expect(502);
    await deps.desk.reconcile();
    await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(200);
    expect(stats(deps.db).totals.external).toEqual({ calls: 1, revenueUsd: 0.1 });
    await deps.desk.reconcile();
    expect(stats(deps.db).totals.external.calls).toBe(1);
  });

  it("only calls it unpaid once the signature has expired unused", async () => {
    let now = Date.now();
    const { app, deps, terms, call } = setup({}, { chain: chain(false), now: () => now }, fakeFacilitator({ settle: timeout }));
    await call(payFor(await terms().expect(402)), "/v1/advise", { "X-Answer-Key": KEY }).expect(502);
    await deps.desk.reconcile();
    await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(409);
    now += 10 * 60_000;
    await deps.desk.reconcile();
    await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(404);
    expect(stats(deps.db).totals.external.calls).toBe(0);
  });

  it("keeps waiting while the chain can't be read", async () => {
    const { app, deps, terms, call } = setup({}, { chain: chain("down") }, fakeFacilitator({ settle: timeout }));
    await call(payFor(await terms().expect(402)), "/v1/advise", { "X-Answer-Key": KEY }).expect(502);
    await deps.desk.reconcile();
    await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(409);
  });

  it("a plain refusal is not charged, keeps no answer and says so", async () => {
    const refuse: FacilitatorClient["settle"] = async (_p, r) => ({ success: false, errorReason: "insufficient_funds", transaction: "", network: r.network });
    const { app, deps, terms, call } = setup({}, {}, fakeFacilitator({ settle: refuse }));
    const res = await call(payFor(await terms().expect(402)), "/v1/advise", { "X-Answer-Key": KEY }).expect(402);
    expect(res.body.error.code).toBe("PAYMENT_FAILED");
    expect(res.body.error.message).toMatch(/not charged/);
    await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(404);
    expect(stats(deps.db).totals.external.calls).toBe(0);
  });

  it("an unreachable payment service before the work starts is a plain 502, not charged", async () => {
    const facilitator = fakeFacilitator();
    facilitator.verify = async () => {
      throw new Error("fetch failed");
    };
    const { terms, call } = setup({}, {}, facilitator);
    const res = await call(payFor(await terms().expect(402)));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(facilitator.settled).toBe(0);
  });

  it("after a restart, work that never reached collecting is unpaid and the rest is looked up", async () => {
    const { deps } = setup({}, { chain: chain(true) });
    const claim = (requestId: string) => {
      const ctx = { requestId, route: "risk" as const };
      const nonce = newNonce();
      expect(deps.desk.claim(ctx, { key: nonce, payer: `0x${requestId.repeat(20)}`, nonce, validBefore: Math.floor(Date.now() / 1000) + 60, asset: "0xa", network: "n", amount: "1" })).toBeNull();
      return ctx;
    };
    claim("11");
    deps.desk.settling(claim("22"));
    const next = new PaymentDesk(deps.db, { log: deps.log, ownWallets: new Set(), advisoryDailyLimit: 1, advisoryDailyLimitPerPayer: 1, chain: chain(true) });
    next.recoverAfterRestart();
    const states = () => Object.fromEntries((deps.db.prepare(`SELECT request_id, state FROM payments`).all() as { request_id: string; state: string }[]).map((r) => [r.request_id, r.state]));
    expect(states()).toEqual({ "11": "failed", "22": "unknown" });
    await next.reconcile();
    expect(states()["22"]).toBe("settled");
  });

  it("only a refusal made before anything is sent proves there was no charge", () => {
    const f = (errorReason?: string, transaction = "") => certainlyNotCharged({ success: false, transaction, errorReason });
    expect(f("insufficient_funds")).toBe(true);
    expect(f("invalid_exact_evm_signature")).toBe(true);
    expect(f("insufficient_funds", "0xabc")).toBe(false);
    expect(f("invalid_exact_evm_nonce_already_used")).toBe(false);
    expect(f("settlement_pending")).toBe(false);
    expect(f("transaction_failed")).toBe(false);
    expect(f()).toBe(false);
    expect(certainlyNotCharged(undefined)).toBe(false);
  });
});

describe("failures leave a trace", () => {
  afterEach(() => vi.useRealTimers());

  it("logs the cause of a failed paid call with its request id, and keeps it from the caller", async () => {
    const { log, lines, text } = captureLog();
    const market = fakeMarket({ at: new Date(), failWith: new Error("429 from https://rpc.example/v2/SECRETKEY") });
    const { terms, call } = setup({ log, market });
    const res = await call(payFor(await terms("/v1/risk").expect(402)), "/v1/risk").expect(502);
    const line = lines.find((l) => l.requestId === res.body.requestId && l.code === "UPSTREAM_UNAVAILABLE");
    expect(line).toMatchObject({ route: "risk", status: 502 });
    expect(line!.err).toContain("429 from");
    expect(text()).not.toContain("SECRETKEY");
    expect(JSON.stringify(res.body)).not.toContain("429");
  });

  it("raises an alert when far more payments pass the check than are collected", async () => {
    const { log, lines } = captureLog();
    const { terms, call } = setup({ log, market: fakeMarket({ at: new Date(), failWith: new Error("down") }) });
    const t = await terms("/v1/risk").expect(402);
    for (let i = 0; i < 6; i++) await call(payFor(t), "/v1/risk").expect(502);
    expect(lines.filter((l) => l.alert === "payments_not_collected")).toHaveLength(1);
  });
});
