// The checks behind the Ledger page. The page's job is to test what the API says, so nothing here
// takes the API's word for which record was asked for, which contract to read or on which chain:
// the id hash is worked out in this browser, and the contracts are fixed when the site is built.
import { KNOWN_LEDGERS, LEDGER_CHAIN_ID, requestIdHash, vigiliaLedgerAbi } from "@vigilia/shared";
import { createPublicClient, http, type Hex } from "viem";
import { baseSepolia } from "viem/chains";
import { LEDGER_ADDRESS, type AttestationDetail } from "./api";

/** The contract this site was built for, then every earlier one, so old records keep verifying. */
export const LEDGERS: Hex[] = [...new Map([LEDGER_ADDRESS, ...KNOWN_LEDGERS].filter((a): a is Hex => a !== null).map((a) => [a.toLowerCase(), a])).values()];

const client = createPublicClient({ chain: baseSepolia, transport: http() });
export { LEDGER_CHAIN_ID };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HASH = /^0x[0-9a-f]{64}$/i;

/** The ledger's name for a record: a request id is hashed here, a hash is taken as it is. */
export function idHashOf(id: string): Hex | null {
  if (UUID.test(id)) return requestIdHash(id.toLowerCase());
  return HASH.test(id) ? (id.toLowerCase() as Hex) : null;
}

export class RecordMismatchError extends Error {}

/** Refuses a record that is not the one asked for, however genuine it is. */
export function checkDetail(detail: AttestationDetail, idHash: Hex): void {
  if (detail.requestIdHash.toLowerCase() !== idHash) throw new RecordMismatchError("The API sent a different record than the one you picked, so it wasn't checked.");
  if (detail.response) checkCopy(detail.response, idHash);
}

/** An answer counts for a record only when the request id inside it is the record's own. */
export function checkCopy(answer: Record<string, unknown>, idHash: Hex): void {
  const id = answer.requestId;
  if (typeof id !== "string" || requestIdHash(id) !== idHash) throw new RecordMismatchError("This answer belongs to a different record than the one you picked.");
}

export type OnchainRecord = { responseHash: Hex | null; ledger: Hex | null; attestedAt: Date | null };

/**
 * Read the record from the pinned contracts. `block` comes from the API and only says where to look:
 * a wrong one finds nothing, it can't make another record pass, because the event is asked for by
 * the id hash worked out here.
 */
export async function readLedger(idHash: Hex, block: number | undefined): Promise<OnchainRecord> {
  if (block !== undefined) {
    const logs = await client.getContractEvents({
      address: LEDGERS,
      abi: vigiliaLedgerAbi,
      eventName: "Attested",
      args: { requestId: idHash },
      fromBlock: BigInt(block),
      toBlock: BigInt(block),
    });
    const first = logs[0];
    if (first?.args.responseHash) return { responseHash: first.args.responseHash, ledger: first.address, attestedAt: first.args.attestedAt ? new Date(Number(first.args.attestedAt) * 1000) : null };
  }
  // No event there. The contract can still say whether it holds the id at all.
  for (const address of LEDGERS) {
    const at = await client.readContract({ address, abi: vigiliaLedgerAbi, functionName: "attestedAt", args: [idHash] });
    if (at > 0n) return { responseHash: null, ledger: address, attestedAt: new Date(Number(at) * 1000) };
  }
  return { responseHash: null, ledger: null, attestedAt: null };
}

export type Verdict = { tone: "ok" | "wait" | "bad"; text: string };

/**
 * `copy` is the hash of an answer, worked out in this browser: the visitor's own ("yours") or the
 * API's stored one ("stored"). Without a copy only the hashes can be compared.
 */
export function judge(v: { copy: Hex | null; from: "yours" | "stored" | null; api: Hex | null; chain: OnchainRecord | null }): Verdict {
  const what = v.from === "yours" ? "Your answer" : "The stored answer";
  if (v.chain?.responseHash) {
    if (v.copy) return v.copy === v.chain.responseHash ? { tone: "ok", text: `${what} matches the ledger` } : { tone: "bad", text: `${what} does not match the ledger` };
    return v.api === v.chain.responseHash
      ? { tone: "ok", text: "The ledger holds this record" }
      : { tone: "bad", text: "The API's hash is not the one on the ledger" };
  }
  if (v.chain?.attestedAt) return { tone: "wait", text: "The ledger holds this record, but its entry isn't in the block the API named, so the hashes couldn't be compared" };
  if (v.copy && v.api) return v.copy === v.api ? { tone: "wait", text: `${what} matches the API's record. Waiting on the ledger.` } : { tone: "bad", text: `${what} does not match the API's record` };
  return { tone: "wait", text: "Not on the ledger yet" };
}
