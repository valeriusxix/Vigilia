// The Ledger page tests what the API says, so it must not lean on the API to do it.
import { KNOWN_LEDGERS, requestIdHash } from "@vigilia/shared";
import { describe, expect, it } from "vitest";
import type { AttestationDetail } from "../src/lib/api";
import { checkCopy, checkDetail, idHashOf, judge, LEDGERS, RecordMismatchError } from "../src/lib/proof";

const ID = "6f0c1c3e-7d0e-4b36-9a8e-1d2b7f1a0c55";
const OTHER_ID = "7f0c1c3e-7d0e-4b36-9a8e-1d2b7f1a0c55";
const A = `0x${"aa".repeat(32)}` as const;
const B = `0x${"bb".repeat(32)}` as const;
const L = KNOWN_LEDGERS[0];
const onchain = (responseHash: typeof A | typeof B | null) => ({ responseHash, ledger: L, attestedAt: new Date(0) });

describe("which record is being checked", () => {
  it("is worked out here, from the id or from its hash", () => {
    expect(idHashOf(ID)).toBe(requestIdHash(ID));
    expect(idHashOf(ID.toUpperCase())).toBe(requestIdHash(ID));
    expect(idHashOf(A)).toBe(A);
    expect(idHashOf("../stats")).toBeNull();
    expect(idHashOf("")).toBeNull();
  });

  it("a different record is refused, however genuine it is", () => {
    const detail = { requestIdHash: requestIdHash(ID), responseHash: A } as unknown as AttestationDetail;
    expect(() => checkDetail(detail, requestIdHash(ID))).not.toThrow();
    expect(() => checkDetail(detail, requestIdHash(OTHER_ID))).toThrow(RecordMismatchError);
    expect(() => checkDetail({ ...detail, response: { requestId: OTHER_ID } }, requestIdHash(ID))).toThrow(RecordMismatchError);
    expect(() => checkCopy({ requestId: ID }, requestIdHash(ID))).not.toThrow();
    expect(() => checkCopy({}, requestIdHash(ID))).toThrow(RecordMismatchError);
  });

  it("the ledger contracts are fixed in the build, the first one included", () => {
    expect(LEDGERS.map((a) => a.toLowerCase())).toContain(KNOWN_LEDGERS[0].toLowerCase());
    expect(new Set(LEDGERS.map((a) => a.toLowerCase())).size).toBe(LEDGERS.length);
  });
});

describe("the verdict", () => {
  it("is good only when the ledger itself agrees", () => {
    expect(judge({ copy: A, from: "yours", api: A, chain: onchain(A) })).toMatchObject({ tone: "ok", text: "Your answer matches the ledger" });
    expect(judge({ copy: null, from: null, api: A, chain: onchain(A) }).tone).toBe("ok");
    // The API agreeing with the answer is not enough.
    expect(judge({ copy: A, from: "yours", api: A, chain: null }).tone).toBe("wait");
    expect(judge({ copy: A, from: "yours", api: A, chain: onchain(null) }).tone).toBe("wait");
  });

  it("is bad when the ledger holds something else, whatever the API says", () => {
    expect(judge({ copy: B, from: "yours", api: B, chain: onchain(A) }).tone).toBe("bad");
    expect(judge({ copy: null, from: null, api: B, chain: onchain(A) }).tone).toBe("bad");
    expect(judge({ copy: A, from: "stored", api: B, chain: null }).tone).toBe("bad");
  });
});
