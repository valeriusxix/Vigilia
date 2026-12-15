import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FEED_STATUSES, RISK_BANDS, ROUTES, vigiliaLedgerAbi } from "@vigilia/shared";

// The ABI (packages/shared/src/ledgerAbi.ts) is written by hand; this keeps it, and the enum order the attester relies on,
// in step with the contract it describes.
const here = dirname(fileURLToPath(import.meta.url));
const sol = readFileSync(resolve(here, "../../../contracts/src/VigiliaLedger.sol"), "utf8");

function enumMembers(name: string): string[] {
  const m = sol.match(new RegExp(`enum\\s+${name}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`enum ${name} not found`);
  return m[1]!
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const solNames = (kind: "error" | "event") => [...sol.matchAll(new RegExp(`^\\s*${kind}\\s+(\\w+)\\s*\\(`, "gm"))].map((m) => m[1]!).sort();
const abiNames = (kind: "error" | "event") => vigiliaLedgerAbi.filter((e) => e.type === kind).map((e) => e.name).sort();

describe("ledger ABI", () => {
  it("uses the contract's enum order for status and band", () => {
    expect(enumMembers("FeedStatus")).toEqual([...FEED_STATUSES]);
    expect(enumMembers("RiskBand")).toEqual([...RISK_BANDS]);
  });

  it("declares every error and event the contract has", () => {
    expect(abiNames("error")).toEqual(solNames("error"));
    expect(abiNames("event")).toEqual(solNames("event"));
  });

  it("only sends route ids the contract accepts", () => {
    const max = Number(sol.match(/MAX_ROUTE\s*=\s*(\d+)/)?.[1]);
    for (const r of Object.values(ROUTES)) {
      expect(r.id).toBeGreaterThanOrEqual(1);
      expect(r.id).toBeLessThanOrEqual(max);
    }
  });

  it("has every external function the API calls", () => {
    const fns = vigiliaLedgerAbi.filter((e) => e.type === "function").map((e) => e.name);
    for (const f of ["attest", "attestBatch", "attestedAt", "setAttester", "isAttester"]) {
      expect(fns).toContain(f);
      expect(sol).toMatch(new RegExp(`\\b${f}\\b`));
    }
  });
});
