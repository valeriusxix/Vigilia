import canonicalize from "canonicalize";
import { keccak256, stringToBytes } from "viem";

/**
 * RFC 8785 canonical JSON of a response body, with the `attestation` field removed.
 * The API and the web Proof page both use this one function (AGENT.md 8.4).
 */
export function canonicalResponseJson(body: Record<string, unknown>): string {
  const { attestation: _ignored, ...rest } = body;
  const out = canonicalize(rest);
  if (out === undefined) throw new Error("response body could not be canonicalized");
  return out;
}

/** keccak256 over the UTF-8 bytes of the canonical JSON. */
export function responseHash(body: Record<string, unknown>): `0x${string}` {
  return keccak256(stringToBytes(canonicalResponseJson(body)));
}

/** The ledger stores keccak256 of the API's UUID string. */
export function requestIdHash(requestId: string): `0x${string}` {
  return keccak256(stringToBytes(requestId));
}
