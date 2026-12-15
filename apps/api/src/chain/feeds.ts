import type { Round } from "@vigilia/engine";
import { BaseError, ContractFunctionRevertedError, type PublicClient } from "viem";
import { aggregatorV3Abi, b20Abi } from "./abis";

export interface LatestRound extends Round {
  decimals: number;
}

export async function readLatest(client: PublicClient, feed: `0x${string}`): Promise<LatestRound> {
  const [decimals, data] = await Promise.all([
    client.readContract({ address: feed, abi: aggregatorV3Abi, functionName: "decimals" }),
    client.readContract({ address: feed, abi: aggregatorV3Abi, functionName: "latestRoundData" }),
  ]);
  const [roundId, answer, , updatedAt] = data;
  if (answer <= 0n) throw new Error(`feed ${feed} returned a non-positive answer`);
  return { roundId, answer, updatedAt: Number(updatedAt), decimals: Number(decimals) };
}

/**
 * Walk back from the latest round with getRoundData until `lookbackDays` or `maxRounds`.
 * Chainlink round ids are phaseId << 64 | aggregatorRoundId; we step the low part and skip
 * reverted or empty rounds. Rounds come back oldest first.
 */
export async function walkBack(
  client: PublicClient,
  feed: `0x${string}`,
  latest: Round,
  opts: { lookbackDays: number; maxRounds: number; nowSec: number; batch?: number },
): Promise<Round[]> {
  const batch = opts.batch ?? 25;
  const floor = opts.nowSec - opts.lookbackDays * 86_400;
  const phase = latest.roundId >> 64n;
  let agg = latest.roundId & ((1n << 64n) - 1n);
  const out: Round[] = [latest];
  let misses = 0;

  while (out.length < opts.maxRounds && agg > 1n && misses < 50) {
    const ids: bigint[] = [];
    for (let i = 0; i < batch && agg > 1n; i++) {
      agg -= 1n;
      ids.push((phase << 64n) | agg);
    }
    const results = await Promise.allSettled(
      ids.map((id) => client.readContract({ address: feed, abi: aggregatorV3Abi, functionName: "getRoundData", args: [id] })),
    );
    let reachedFloor = false;
    for (const r of results) {
      if (r.status !== "fulfilled") {
        // A reverted round is a gap in the feed and can be skipped. Anything else (a 429, a
        // timeout) means we couldn't read it, so fail rather than answer on a short history.
        if (!isRevert(r.reason)) throw new RoundHistoryError(feed, r.reason);
        misses++;
        continue;
      }
      const [roundId, answer, , updatedAt] = r.value;
      if (answer <= 0n || updatedAt === 0n) {
        misses++;
        continue;
      }
      if (Number(updatedAt) < floor) {
        reachedFloor = true;
        break;
      }
      out.push({ roundId, answer, updatedAt: Number(updatedAt) });
      if (out.length >= opts.maxRounds) break;
    }
    if (reachedFloor) break;
  }
  return out.sort((a, b) => a.updatedAt - b.updatedAt);
}

export class RoundHistoryError extends Error {
  constructor(feed: string, cause: unknown) {
    super(`could not read round history for ${feed}: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`);
    this.name = "RoundHistoryError";
  }
}

export function isRevert(err: unknown): boolean {
  return err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError;
}

export interface MultiplierRead {
  multiplierWad: bigint;
  changeScheduled: boolean;
}

export async function readMultiplier(client: PublicClient, token: `0x${string}`, nowSec: number): Promise<MultiplierRead> {
  const [current, next, effectiveAt] = await Promise.all([
    client.readContract({ address: token, abi: b20Abi, functionName: "uiMultiplier" }),
    client.readContract({ address: token, abi: b20Abi, functionName: "newUIMultiplier" }),
    client.readContract({ address: token, abi: b20Abi, functionName: "effectiveAt" }),
  ]);
  const pending = effectiveAt > BigInt(nowSec);
  // While a change is pending, uiMultiplier still reports the current value.
  return { multiplierWad: current, changeScheduled: pending && next !== current };
}

/** How long after the sequencer comes back up prices are still treated as stale (Chainlink's recommendation). */
export const SEQUENCER_GRACE_SECONDS = 3600;

/**
 * Chainlink L2 sequencer uptime feed: answer 0 = up, 1 = down; startedAt = when that status began.
 * Counts as down while the sequencer is down and for a grace period after it comes back, since
 * feeds may not have caught up yet. A round with startedAt 0 is not initialised and counts as down.
 */
export async function readSequencerDown(client: PublicClient, feed: `0x${string}`, nowSec: number, graceSeconds = SEQUENCER_GRACE_SECONDS): Promise<boolean> {
  const [, answer, startedAt] = await client.readContract({ address: feed, abi: aggregatorV3Abi, functionName: "latestRoundData" });
  if (answer === 1n || startedAt === 0n) return true;
  return nowSec - Number(startedAt) < graceSeconds;
}
