// What a customer told us, and what they paid for, is shown to them alone.
import request from "supertest";
import { describe, expect, it } from "vitest";
import { requestIdHash, responseHash } from "@vigilia/shared";
import { createApp } from "../src/app";
import { hashAnswerKey } from "../src/answers";
import { openDb, recordCall, type Db } from "../src/db";
import { baseDeps, fakeFacilitator, paidBy, PAYER, payFor, TOKEN } from "./fixtures";

const BODY = { token: TOKEN, amountTokens: "12345.678", debtUsd: "54321.09", liquidationLtv: "0.7" };
const KEY = "a".repeat(43);

async function paidRisk(key?: string) {
  const deps = baseDeps({ payment: paidBy(fakeFacilitator()) });
  const app = createApp(deps);
  const headers = { accept: "application/json", ...(key ? { "X-Answer-Key": key } : {}) };
  const terms = await request(app).post("/v1/risk").set(headers).send(BODY).expect(402);
  const res = await request(app).post("/v1/risk").set({ ...headers, "PAYMENT-SIGNATURE": payFor(terms) }).send(BODY).expect(200);
  return { app, deps, res, id: res.body.requestId as string };
}

describe("the public list", () => {
  it("shows hashes, the token and the hour, and nothing that names the customer or the position", async () => {
    const { app, id, res } = await paidRisk();
    const list = await request(app).get("/v1/attestations").expect(200);
    expect(list.body.attestations).toHaveLength(1);
    const row = list.body.attestations[0];
    expect(row.requestIdHash).toBe(requestIdHash(id));
    expect(row.responseHash).toBe(responseHash(res.body));
    expect(row.createdAt).toMatch(/T\d\d:00:00\.000Z$/);
    const text = JSON.stringify(list.body);
    for (const secret of [id, res.body.attestation.answerKey, PAYER, "12345.678", "54321.09"]) expect(text).not.toContain(secret);
  });
});

describe("one record", () => {
  it("comes without the answer unless its key is sent, by id or by hash", async () => {
    const { app, id, res } = await paidRisk();
    const key = res.body.attestation.answerKey as string;
    for (const name of [id, requestIdHash(id)]) {
      const closed = await request(app).get(`/v1/attestations/${name}`).expect(200);
      expect(closed.body.response).toBeUndefined();
      expect(closed.body.requestId).toBeUndefined();
      const wrong = await request(app).get(`/v1/attestations/${name}`).set("X-Answer-Key", "b".repeat(43)).expect(200);
      expect(wrong.body.response).toBeUndefined();
      const open = await request(app).get(`/v1/attestations/${name}`).set("X-Answer-Key", key).expect(200);
      expect(open.body.response.position).toEqual(res.body.position);
      expect(responseHash(open.body.response)).toBe(res.body.attestation.responseHash);
      expect(open.headers["cache-control"]).toContain("no-store");
    }
    await request(app).get("/v1/attestations/not-an-id").expect(400);
  });

  it("records from before answer keys stay closed, except the ones our own wallets paid for", async () => {
    const db = openDb(":memory:");
    const legacy = (requestId: string, isOwn: boolean) => {
      const body = { requestId, token: { address: TOKEN, ticker: "TSLA" }, feed: {}, gapRisk: {} };
      db.prepare(
        `INSERT INTO attestations (request_id, request_id_hash, response_hash, token, feed_updated_at, feed_answer, feed_status, band, route, route_name, body, chain_id, state, tx_hash, block_number, created_at)
         VALUES (?, ?, ?, ?, 1, '1', 0, 1, 2, 'risk', ?, 84532, 'confirmed', '0xabc', 5, 1)`,
      ).run(requestId, requestIdHash(requestId), responseHash(body), TOKEN, JSON.stringify(body));
      recordCall(db, { requestId, route: "risk", token: TOKEN, payer: PAYER, amountUsd: 0.03, amountAtomic: null, network: null, settlement: "0x1", isOwn, createdAt: 1 });
    };
    const ours = "11111111-1111-4111-8111-111111111111";
    const theirs = "22222222-2222-4222-8222-222222222222";
    legacy(ours, true);
    legacy(theirs, false);
    const app = createApp(baseDeps({ db }));
    const a = await request(app).get(`/v1/attestations/${requestIdHash(ours)}`).expect(200);
    expect(responseHash(a.body.response)).toBe(a.body.responseHash); // still checks out end to end
    const b = await request(app).get(`/v1/attestations/${theirs}`).set("X-Answer-Key", KEY).expect(200);
    expect(b.body.response).toBeUndefined();
    expect(b.body.status).toBe("confirmed"); // the record itself still verifies
  });
});

describe("answer keys", () => {
  it("a client can bring its own, and only its hash is stored", async () => {
    const { app, deps, res } = await paidRisk(KEY);
    expect(res.body.attestation.answerKey).toBe(KEY);
    const again = await request(app).get("/v1/answer").set("X-Answer-Key", KEY).expect(200);
    expect(responseHash(again.body)).toBe(res.body.attestation.responseHash);
    const row = deps.db.prepare(`SELECT * FROM attestations`).get() as Record<string, unknown>;
    expect(row.answer_key_hash).toBe(hashAnswerKey(KEY));
    expect(JSON.stringify(row)).not.toContain(KEY);
  });

  it("a used key is refused before any payment is asked for, and a weak one is never accepted", async () => {
    const { app } = await paidRisk(KEY);
    const used = await request(app).post("/v1/risk").set("X-Answer-Key", KEY).send(BODY).expect(409);
    expect(used.body.error.code).toBe("ANSWER_KEY_USED");
    expect((await request(app).post("/v1/risk").set("X-Answer-Key", "short").send(BODY).expect(400)).body.error.code).toBe("INVALID_ANSWER_KEY");
    await request(app).get("/v1/answer").expect(400);
    await request(app).get("/v1/answer").set("X-Answer-Key", "c".repeat(43)).expect(404);
  });

  it("every answer carries a fresh salt, so its public hash can't be guessed at", async () => {
    const a = await paidRisk();
    const b = await paidRisk();
    expect(a.res.body.salt).toMatch(/^0x[0-9a-f]{64}$/);
    expect(a.res.body.salt).not.toBe(b.res.body.salt);
  });
});

describe("a database from the first release", () => {
  it("gains the new columns, keeps its records and loses stored addresses", () => {
    const db: Db = openDb(":memory:");
    db.exec(`DROP INDEX attestations_answer_key; ALTER TABLE attestations DROP COLUMN answer_key_hash; ALTER TABLE attestations DROP COLUMN ledger;`);
    expect((db.prepare(`PRAGMA table_info(attestations)`).all() as { name: string }[]).map((c) => c.name)).not.toContain("ledger");
    // openDb runs the same steps on a file; here they run on a copy of the old shape.
    const file = `/tmp/vigilia-old-${process.pid}-${Date.now()}.sqlite`;
    db.prepare(`INSERT INTO attestations (request_id, request_id_hash, response_hash, token, feed_updated_at, feed_answer, feed_status, band, route, route_name, body, chain_id, last_error, created_at)
      VALUES ('r', '0x1', '0x2', '0x3', 1, '1', 0, 0, 1, 'quote', '{}', 84532, 'failed at https://rpc.example/v2/KEY', 1)`).run();
    db.exec(`VACUUM INTO '${file}'`);
    const opened = openDb(file);
    const row = opened.prepare(`SELECT * FROM attestations`).get() as Record<string, unknown>;
    expect(row).toMatchObject({ request_id: "r", answer_key_hash: null, ledger: null, last_error: null });
    opened.close();
  });
});
