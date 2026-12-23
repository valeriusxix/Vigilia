import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { AdvisoryError, ClaudeAdvisor } from "../src/advise/claude";
import { createApp } from "../src/app";
import { calendarCoversThrough } from "../src/config";
import { recordCall, stats } from "../src/db";
import { reopenLabel } from "../src/service";
import { buildRisk } from "../src/service";
import { baseDeps, fakeFacilitator, fakeMarket, NOW, paidBy, PAYER, payFor, TOKEN } from "./fixtures";

const sampleRisk = async () => {
  const d = baseDeps();
  return buildRisk("r1", await d.market.snapshot(TOKEN, NOW.getTime() / 1000), { token: TOKEN, amountTokens: "10" }, d.calendar, NOW);
};

describe("revenue stats (N12)", () => {
  it("free mode answers paid routes without counting them as revenue", async () => {
    const app = createApp(baseDeps());
    await request(app).get(`/v1/quote?token=${TOKEN}`).expect(200);
    const s = await request(app).get("/v1/stats").expect(200);
    expect(s.body.totals.external.calls).toBe(0);
    expect(s.body.totals.external.revenueUsd).toBe(0);
  });

  it("only a call with a payer and a settlement transaction counts", () => {
    const { db } = baseDeps();
    const row = { route: "quote", token: TOKEN, amountUsd: 0.01, amountAtomic: null, network: null, isOwn: false, createdAt: 1 };
    recordCall(db, { ...row, requestId: "a", payer: null, settlement: "0xabc" });
    recordCall(db, { ...row, requestId: "b", payer: PAYER, settlement: null });
    recordCall(db, { ...row, requestId: "c", payer: PAYER, settlement: "" });
    recordCall(db, { ...row, requestId: "d", payer: PAYER, settlement: "0xabc" });
    expect(stats(db).totals.external).toEqual({ calls: 1, revenueUsd: 0.01 });
  });
});

describe("advise without an advisor", () => {
  it("answers 503 before asking for a payment", async () => {
    const facilitator = fakeFacilitator();
    const app = createApp(baseDeps({ payment: paidBy(facilitator), advisor: null }));
    const res = await request(app).post("/v1/advise").set("accept", "application/json").send({ token: TOKEN, amountTokens: "1" }).expect(503);
    expect(res.headers["payment-required"]).toBeUndefined();
    expect(res.body.error.code).toBe("ADVISORY_UNAVAILABLE");
  });
});

describe("advisor errors", () => {
  it("an API error from the advisor is a 503 advisory failure, never settled", async () => {
    const facilitator = fakeFacilitator();
    const advisor = { advise: async () => { throw new TypeError("fetch failed"); } };
    const app = createApp(baseDeps({ payment: paidBy(facilitator), advisor }));
    const body = { token: TOKEN, amountTokens: "1" };
    const first = await request(app).post("/v1/advise").set("accept", "application/json").send(body).expect(402);
    const res = await request(app).post("/v1/advise").set("accept", "application/json").set("PAYMENT-SIGNATURE", payFor(first)).send(body);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("ADVISORY_UNAVAILABLE");
    expect(facilitator.settled).toBe(0);
  });

  it("a reply that does not match the advisory shape is an AdvisoryError", async () => {
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            id: "msg",
            type: "message",
            role: "assistant",
            model: "m",
            stop_reason: "end_turn",
            content: [{ type: "text", text: JSON.stringify({ headline: 7, summary: "x" }) }],
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const advisor = new ClaudeAdvisor({ authToken: "t", baseURL: base }, "m");
      await expect(advisor.advise(await sampleRisk())).rejects.toBeInstanceOf(AdvisoryError);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("free routes", () => {
  it("rate limits each route on its own counter", async () => {
    const app = createApp(baseDeps());
    for (let i = 0; i < 60; i++) await request(app).get("/llms.txt").expect(200);
    await request(app).get("/llms.txt").expect(429);
    await request(app).get("/v1/stocks").expect(200);
  });

  it("tells a failed feed read apart from a token with no feed", async () => {
    const market = fakeMarket();
    market.latest = async () => {
      throw new Error("rpc down");
    };
    const res = await request(createApp(baseDeps({ market }))).get("/v1/stocks").expect(200);
    expect(res.body.stocks[0].feed).toBeNull();
    expect(res.body.stocks[0].feedError).toMatch(/could not be read/);
  });

  it("describes request bodies as sent, with a real token schema", async () => {
    const o = await request(createApp(baseDeps())).get("/openapi.json").expect(200);
    const body = o.body.paths["/v1/risk"].post.requestBody.content["application/json"].schema;
    expect(body.properties.token).not.toEqual({});
    expect(o.body.paths["/v1/attestations"]).toBeDefined();
    expect(o.body.paths["/v1/advise"].post.responses["502"]).toBeDefined();
  });

  it("does not list a route that does not exist", async () => {
    const res = await request(createApp(baseDeps())).get("/").expect(200);
    expect(res.body.endpoints.map((e: { path: string }) => e.path)).not.toContain("/v1/portfolio");
  });
});

describe("calendar", () => {
  it("knows how far the holiday list reaches", () => {
    expect(calendarCoversThrough({ holidays: ["2026-01-01", "2028-12-25"] })?.toISOString()).toBe("2028-12-31T23:59:59.000Z");
    expect(calendarCoversThrough({ holidays: [] })).toBeNull();
  });

  it("labels the reopen in the calendar's own zone", () => {
    const d = new Date("2026-12-14T01:00:00Z");
    expect(reopenLabel(d, "America/New_York")).toBe("Sunday 20:00 ET");
    expect(reopenLabel(d, "Europe/London")).toBe("Monday 01:00 GMT");
  });
});
