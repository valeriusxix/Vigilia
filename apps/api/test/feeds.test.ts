import { describe, expect, it } from "vitest";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, HttpRequestError, type PublicClient } from "viem";
import { aggregatorV3Abi } from "../src/chain/abis";
import { isRevert, RoundHistoryError, walkBack } from "../src/chain/feeds";

const feed = "0x00000000000000000000000000000000000000f1" as const;
const phase = 1n << 64n;
const now = 1_800_000_000;

function revert(): Error {
  const cause = new ContractFunctionRevertedError({ abi: aggregatorV3Abi, functionName: "getRoundData", message: "No data present" });
  return new ContractFunctionExecutionError(cause, { abi: aggregatorV3Abi, functionName: "getRoundData", args: [0n], contractAddress: feed });
}

function client(fail: (agg: bigint) => Error | null): PublicClient {
  return {
    readContract: async ({ args }: { args: [bigint] }) => {
      const agg = args[0] & ((1n << 64n) - 1n);
      const err = fail(agg);
      if (err) throw err;
      return [args[0], 100n + agg, 0n, BigInt(now - Number(100n - agg) * 60), args[0]];
    },
  } as unknown as PublicClient;
}

const latest = { roundId: phase | 100n, answer: 200n, updatedAt: now };
const opts = { lookbackDays: 1, maxRounds: 40, nowSec: now, batch: 10 };

describe("walkBack", () => {
  it("skips reverted rounds", async () => {
    const rounds = await walkBack(client((a) => (a === 95n ? revert() : null)), feed, latest, opts);
    expect(rounds.length).toBe(40);
    expect(rounds.some((r) => (r.roundId & ((1n << 64n) - 1n)) === 95n)).toBe(false);
  });

  it("fails instead of returning a short history when a read is rejected", async () => {
    const rateLimited = new HttpRequestError({ url: "https://mainnet.base.org", status: 429, details: "Too Many Requests" });
    await expect(walkBack(client((a) => (a === 95n ? rateLimited : null)), feed, latest, opts)).rejects.toBeInstanceOf(RoundHistoryError);
  });
});

describe("isRevert", () => {
  it("tells a revert from a transport error", () => {
    expect(isRevert(revert())).toBe(true);
    expect(isRevert(new HttpRequestError({ url: "https://x", status: 429 }))).toBe(false);
    expect(isRevert(new Error("boom"))).toBe(false);
  });
});
