import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { BaseStocksApi, nextPageToken, underlyingTicker } from "../src/chain/baseApi";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

describe("underlyingTicker", () => {
  it("drops Base's lowercase c", () => {
    expect(underlyingTicker("TSLAc")).toBe("TSLA");
    expect(underlyingTicker("BRK.Bc")).toBe("BRK.B");
    expect(underlyingTicker("TSLA")).toBe("TSLA");
    expect(underlyingTicker("CRCLc")).toBe("CRCL");
  });
});

describe("nextPageToken", () => {
  it("finds the token at the top level or one object down", () => {
    expect(nextPageToken({ tokens: [], next_page_token: "abc" })).toBe("abc");
    expect(nextPageToken({ tokens: [], pagination: { next_page_token: "xyz" } })).toBe("xyz");
    expect(nextPageToken({ tokens: [] })).toBeNull();
  });
});

describe("BaseStocksApi.list", () => {
  it("follows next_page_token until the last page", async () => {
    const pages: Record<string, unknown> = {
      "": { tokens: [{ contract_address: addr(1), symbol: "TSLAc", multiplier: 1 }], next_page_token: "p2" },
      "?page_token=p2": { tokens: [{ contract_address: addr(2), symbol: "COINc", multiplier: 1 }] },
    };
    const fetchImpl = (async (url: string) => {
      const body = pages[url.replace("https://x", "")];
      return new Response(JSON.stringify(body), { status: body ? 200 : 404 });
    }) as unknown as typeof fetch;
    const api = new BaseStocksApi("https://x", pino({ level: "silent" }), 0, fetchImpl);
    const tokens = await api.list();
    expect(tokens.map((t) => t.ticker)).toEqual(["TSLA", "COIN"]);
    expect(tokens[0]!.symbol).toBe("TSLAc");
  });

  it("stops if a page repeats what it already has", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ tokens: [{ contract_address: addr(1), symbol: "TSLAc" }], next_page_token: `t${calls}` }));
    }) as unknown as typeof fetch;
    const api = new BaseStocksApi("https://x", pino({ level: "silent" }), 0, fetchImpl);
    expect((await api.list()).length).toBe(1);
    expect(calls).toBe(2);
  });
});
