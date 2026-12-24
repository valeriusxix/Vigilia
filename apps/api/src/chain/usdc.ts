// Asks USDC itself whether a signed payment (EIP-3009 authorization) was used. Read only.
import { createPublicClient, http, type Hex, type PublicClient } from "viem";
import { base, baseSepolia } from "viem/chains";
import type { PaymentChain } from "../payments";

const eip3009Abi = [
  {
    type: "function",
    name: "authorizationState",
    stateMutability: "view",
    inputs: [
      { name: "authorizer", type: "address" },
      { name: "nonce", type: "bytes32" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    type: "event",
    name: "AuthorizationUsed",
    inputs: [
      { name: "authorizer", type: "address", indexed: true },
      { name: "nonce", type: "bytes32", indexed: true },
    ],
  },
] as const;

/** Base makes a block every 2 s; a payment is looked up within minutes, so an hour of blocks is plenty. */
const SEARCH_BLOCKS = 1_800n;

export function usdcPaymentChain(network: "eip155:8453" | "eip155:84532", rpcUrl: string): PaymentChain {
  const client = createPublicClient({
    chain: network === "eip155:8453" ? base : baseSepolia,
    transport: http(rpcUrl, { timeout: 15_000 }),
  }) as PublicClient;
  return {
    authorizationUsed: (asset, payer, nonce) =>
      client.readContract({ address: asset as Hex, abi: eip3009Abi, functionName: "authorizationState", args: [payer as Hex, nonce as Hex] }),
    async findTransaction(asset, payer, nonce) {
      const head = await client.getBlockNumber();
      const logs = await client.getContractEvents({
        address: asset as Hex,
        abi: eip3009Abi,
        eventName: "AuthorizationUsed",
        args: { authorizer: payer as Hex, nonce: nonce as Hex },
        fromBlock: head > SEARCH_BLOCKS ? head - SEARCH_BLOCKS : 0n,
        toBlock: head,
      });
      return logs[0]?.transactionHash ?? null;
    },
  };
}
