// Rule N10 in code: an advisory only ever goes out with figures the engine produced.
import { beforeAll, describe, expect, it } from "vitest";
import type { RiskResponse } from "@vigilia/shared";
import { figuresIn, unknownFigures } from "../src/advise/numbers";
import { missedChecks } from "../src/market";
import { buildRisk } from "../src/service";
import { baseDeps, okAdvisor, TOKEN, WEEKEND, fakeMarket } from "./fixtures";

let risk: RiskResponse;
beforeAll(async () => {
  const d = baseDeps();
  const market = fakeMarket({ at: WEEKEND });
  risk = buildRisk("r", await market.snapshot(TOKEN, WEEKEND.getTime() / 1000), { token: TOKEN, amountTokens: "50", debtUsd: "4000", liquidationLtv: "0.7", entryPrice: "150" }, d.calendar, WEEKEND);
});
const note = (summary: string) => ({ headline: "Risk note", summary, watchItems: [], whatWouldChangeThis: "A new price." });
const unknown = (summary: string) => unknownFigures(note(summary), risk);

describe("figures in an advisory", () => {
  it("reads money, percentages and plain numbers", () => {
    expect(figuresIn("Up 4.5% to $1,234.50, about 2.5k tokens, open 24/5").map((f) => [f.kind, f.value])).toEqual([
      ["percent", 4.5],
      ["money", 1234.5],
      ["plain", 2500],
    ]);
  });

  it("lets through the engine's own figures, also written shorter", () => {
    const p = risk.position;
    expect(unknown(`The position is worth $${Number(p.valueUsd).toLocaleString("en-US")} and is ${p.distancePct}% from liquidation at $${p.liquidationPrice}.`)).toEqual([]);
    expect(unknown(`Loan-to-value is ${(p.ltv! * 100).toFixed(1)}%.`)).toEqual([]);
    expect(unknown(`A 95% move is about ${risk.gapRisk.move95Pct}%.`)).toEqual([]);
    expect(unknown("No figure at all.")).toEqual([]);
  });

  it("stops a figure the engine never gave, and one with the wrong unit", () => {
    expect(unknown("The price should reach $987.65 by Monday.")).toEqual(["$987.65"]);
    expect(unknown("There is a 73.21% chance of a gap.")).toHaveLength(1);
    expect(unknown(`The position could lose ${risk.position.valueUsd}%.`)).toHaveLength(1);
  });

  it("the advisory used in the other tests passes", async () => {
    const { model: _m, ...advisory } = await okAdvisor.advise(risk);
    expect(unknownFigures(advisory, risk)).toEqual([]);
  });
});

describe("checks that could not run are said out loud", () => {
  const all = { pauseKnown: true, multiplierOnchain: true, sequencerChecked: true, listAgeSeconds: 60 };
  it("says nothing when every check ran, and one line for each that didn't", () => {
    expect(missedChecks(all)).toEqual([]);
    expect(missedChecks({ ...all, pauseKnown: false })[0]).toMatch(/paused/);
    expect(missedChecks({ ...all, listAgeSeconds: 3600 })[0]).toMatch(/60 minutes/);
    expect(missedChecks({ ...all, multiplierOnchain: false })[0]).toMatch(/multiplier/);
    expect(missedChecks({ ...all, sequencerChecked: false })[0]).toMatch(/sequencer/);
  });

  it("they travel with the answer", async () => {
    const d = baseDeps();
    const snap = { ...(await d.market.snapshot(TOKEN, WEEKEND.getTime() / 1000)), checksMissed: ["The pause could not be read."] };
    expect(buildRisk("r", snap, { token: TOKEN, amountTokens: "1" }, d.calendar, WEEKEND).warnings).toContain("The pause could not be read.");
  });
});
