import { describe, expect, it } from "vitest";
import { isSessionOpen, nextSessionOpen, openRunEnd, openRunStart, sameOpenRun, zonedToUtc } from "../src/calendar";
import { at, calendar } from "./helpers";

describe("market calendar (24/5 model, America/New_York)", () => {
  it("converts New York wall time to UTC across DST", () => {
    expect(zonedToUtc(2026, 12, 13, 20, 0, "America/New_York").toISOString()).toBe("2026-12-14T01:00:00.000Z"); // EST
    expect(zonedToUtc(2026, 7, 12, 20, 0, "America/New_York").toISOString()).toBe("2026-07-13T00:00:00.000Z"); // EDT
  });

  it("is open on a Wednesday afternoon", () => {
    expect(isSessionOpen(at("2026-12-09T18:00:00Z"), calendar)).toBe(true);
  });

  it("closes at Friday 20:00 ET and reopens Sunday 20:00 ET", () => {
    expect(isSessionOpen(at("2026-12-12T00:59:00Z"), calendar)).toBe(true); // Fri 19:59 ET
    expect(isSessionOpen(at("2026-12-12T01:00:00Z"), calendar)).toBe(false); // Fri 20:00 ET
    expect(isSessionOpen(at("2026-12-12T15:00:00Z"), calendar)).toBe(false); // Saturday
    expect(nextSessionOpen(at("2026-12-12T15:00:00Z"), calendar)?.toISOString()).toBe("2026-12-14T01:00:00.000Z");
    expect(isSessionOpen(at("2026-12-14T01:00:00Z"), calendar)).toBe(true); // Sun 20:00 ET
  });

  it("returns null for the next open while the session is open", () => {
    expect(nextSessionOpen(at("2026-12-09T18:00:00Z"), calendar)).toBeNull();
  });

  it("treats Christmas Day 2026 (a Friday) as closed from Christmas Eve 17:00 ET to Sunday 20:00 ET", () => {
    expect(isSessionOpen(at("2026-12-24T21:59:00Z"), calendar)).toBe(true); // Thu 16:59 ET
    expect(isSessionOpen(at("2026-12-24T22:00:00Z"), calendar)).toBe(false); // Thu 17:00 ET, late trading over
    expect(isSessionOpen(at("2026-12-25T02:00:00Z"), calendar)).toBe(false); // Thu 21:00 ET
    expect(nextSessionOpen(at("2026-12-24T22:00:00Z"), calendar)?.toISOString()).toBe("2026-12-28T01:00:00.000Z");
    expect(nextSessionOpen(at("2026-12-25T02:00:00Z"), calendar)?.toISOString()).toBe("2026-12-28T01:00:00.000Z");
    expect(openRunEnd(at("2026-12-22T18:00:00Z"), calendar)?.toISOString()).toBe("2026-12-24T22:00:00.000Z");
  });

  it("reopens the same evening when the day after an early close trades", () => {
    // Mon 2028-07-03 closes early and Tue 07-04 is a holiday, so trading is back Tue 20:00 EDT.
    expect(isSessionOpen(at("2028-07-03T21:00:00Z"), calendar)).toBe(false);
    expect(nextSessionOpen(at("2028-07-03T21:00:00Z"), calendar)?.toISOString()).toBe("2028-07-05T00:00:00.000Z");
    // An early close in the middle of a week: closed 17:00 to 20:00 ET only, and the runs don't join up.
    const wed = { ...calendar, holidays: [], earlyCloses: { "2026-12-09": "17:00" } };
    expect(isSessionOpen(at("2026-12-09T22:30:00Z"), wed)).toBe(false);
    expect(nextSessionOpen(at("2026-12-09T22:30:00Z"), wed)?.toISOString()).toBe("2026-12-10T01:00:00.000Z");
    expect(isSessionOpen(at("2026-12-10T01:00:00Z"), wed)).toBe(true);
    expect(openRunStart(at("2026-12-10T15:00:00Z"), wed)?.toISOString()).toBe("2026-12-10T01:00:00.000Z");
    expect(sameOpenRun(at("2026-12-09T15:00:00Z"), at("2026-12-10T15:00:00Z"), wed)).toBe(false);
  });

  it("refuses a calendar whose times can't be read", () => {
    expect(() => isSessionOpen(at("2026-12-09T18:00:00Z"), { ...calendar, earlyCloses: { "2026-12-09": "5pm" } })).toThrow(/early close/);
    expect(() => isSessionOpen(at("2026-12-09T18:00:00Z"), { ...calendar, sessionBoundary: "25:00" })).toThrow(/sessionBoundary/);
  });

  it("handles the spring DST change (Sunday 2026-03-08 20:00 EDT)", () => {
    expect(nextSessionOpen(at("2026-03-07T12:00:00Z"), calendar)?.toISOString()).toBe("2026-03-09T00:00:00.000Z");
  });

  it("finds the end of a contiguous open run", () => {
    expect(openRunEnd(at("2026-12-09T18:00:00Z"), calendar)?.toISOString()).toBe("2026-12-12T01:00:00.000Z");
    expect(openRunEnd(at("2026-12-12T15:00:00Z"), calendar)).toBeNull();
  });

  it("knows when two readings sit in the same open run", () => {
    expect(sameOpenRun(at("2026-12-08T18:00:00Z"), at("2026-12-09T18:00:00Z"), calendar)).toBe(true);
    expect(sameOpenRun(at("2026-12-11T20:00:00Z"), at("2026-12-14T15:00:00Z"), calendar)).toBe(false);
  });

  it("finds the start of a contiguous open run", () => {
    expect(openRunStart(at("2026-12-09T18:00:00Z"), calendar)?.toISOString()).toBe("2026-12-07T01:00:00.000Z"); // Sun 20:00 ET
    expect(openRunStart(at("2026-12-12T15:00:00Z"), calendar)).toBeNull();
    // After Christmas (Fri 2026-12-25) the run restarts on Sun 2026-12-27 20:00 ET.
    expect(openRunStart(at("2026-12-29T15:00:00Z"), calendar)?.toISOString()).toBe("2026-12-28T01:00:00.000Z");
  });
});
