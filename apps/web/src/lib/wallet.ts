// Browser wallet and x402 payments. Loaded on demand so viem and x402 stay out of the first paint.
// Signer shape checked against @x402/evm 2.34.0: ClientEvmSigner = { address, signTypedData }.
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createPublicClient, createWalletClient, custom, erc20Abi, http, type EIP1193Provider, type WalletClient } from "viem";
import { base, baseSepolia } from "viem/chains";
import { API_URL, CHAIN } from "./api";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export const chain = CHAIN === "base" ? base : baseSepolia;
export const networkId = `eip155:${chain.id}`;
export const publicClient = createPublicClient({ chain, transport: http() });

let wallet: WalletClient | null = null;

export function hasInjectedWallet(): boolean {
  return typeof window !== "undefined" && !!window.ethereum;
}

export async function connect(): Promise<{ address: `0x${string}`; chainId: number }> {
  if (!window.ethereum) throw new Error("No browser wallet found. Install Coinbase Wallet or another wallet extension.");
  wallet = createWalletClient({ transport: custom(window.ethereum) });
  const [address] = await wallet.requestAddresses();
  if (!address) throw new Error("The wallet did not share an address.");
  return { address, chainId: await wallet.getChainId() };
}

export async function currentChainId(): Promise<number | null> {
  return wallet ? wallet.getChainId() : null;
}

/** The EIP-1193 error code, wherever viem nested it. */
function rpcCode(err: unknown): number | undefined {
  for (let e = err as { code?: unknown; cause?: unknown } | undefined, depth = 0; e && depth < 5; e = e.cause as typeof e, depth++) {
    if (typeof e.code === "number") return e.code;
  }
  return undefined;
}

export async function switchToTarget(): Promise<void> {
  if (!wallet) throw new Error("Connect a wallet first.");
  try {
    await wallet.switchChain({ id: chain.id });
  } catch (err) {
    // Only "unknown chain" (4902) means the wallet needs the chain added. A refusal (4001)
    // or anything else is passed on, not answered with a second prompt.
    if (rpcCode(err) !== 4902) throw err;
    await wallet.addChain({ chain });
    await wallet.switchChain({ id: chain.id });
  }
}

/** True when the person said no in their wallet. */
export const isUserRejection = (err: unknown) => rpcCode(err) === 4001 || /user (rejected|denied)/i.test(err instanceof Error ? err.message : String(err));

export function onWalletEvents(cb: { accounts: (a: string[]) => void; chain: (id: number) => void }): () => void {
  const eth = window.ethereum as (EIP1193Provider & { removeListener?: (e: string, f: (...a: never[]) => void) => void }) | undefined;
  if (!eth) return () => {};
  const a = (accs: string[]) => cb.accounts(accs);
  const c = (hex: string) => cb.chain(Number(hex));
  eth.on("accountsChanged", a as never);
  eth.on("chainChanged", c as never);
  return () => {
    eth.removeListener?.("accountsChanged", a as never);
    eth.removeListener?.("chainChanged", c as never);
  };
}

export type Terms = { amountAtomic: string; amountUsd: number; payTo: `0x${string}`; asset: `0x${string}`; network: string };
export type Receipt = { amountUsd: number; payer: string; network: string; transaction: string | null };

function initFor(method: "GET" | "POST", body?: unknown): RequestInit {
  return {
    method,
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  };
}

/** Ask the API what a call costs. An unpaid request is answered with a 402; nothing is charged. */
export async function getTerms(path: string, method: "GET" | "POST", body?: unknown): Promise<Terms | { free: true; json: unknown }> {
  const res = await fetch(`${API_URL}${path}`, initFor(method, body));
  if (res.status === 402) {
    const header = res.headers.get("payment-required");
    if (!header) throw new Error("The API asked for payment but sent no terms.");
    const a = decodePaymentRequiredHeader(header).accepts[0];
    if (!a) throw new Error("The API sent no payment option.");
    if (a.network !== networkId) {
      throw new Error(`The API asks for payment on ${a.network}, but this site pays on ${networkId}.`);
    }
    return { amountAtomic: a.amount, amountUsd: Number(a.amount) / 1e6, payTo: a.payTo as `0x${string}`, asset: a.asset as `0x${string}`, network: a.network };
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) throw new Error(json.error?.message ?? `Request failed (${res.status})`);
  return { free: true, json }; // payments switched off on this API (local dev)
}

export async function usdcBalance(address: `0x${string}`, asset: `0x${string}`): Promise<bigint> {
  return publicClient.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [address] });
}

/** The API answered with an error status: x402 never settles those, so nothing was charged. */
export class NoChargeError extends Error {}
/**
 * The payment was signed, then something broke before a clean answer came back. The API may
 * have settled it, so the page must not promise that nothing was charged.
 */
export class MaybeChargedError extends Error {}

/** Sign and pay. The x402 client signs an EIP-3009 authorization; the API settles only on success. */
export async function payAndCall(
  path: string,
  method: "GET" | "POST",
  body: unknown,
  address: `0x${string}`,
  terms: Terms,
): Promise<{ json: Record<string, unknown>; receipt: Receipt | null }> {
  if (!wallet) throw new Error("Connect a wallet first.");
  const w = wallet;
  let signed = false;
  const signer = {
    address,
    signTypedData: async (m: { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }) => {
      const sig = await (w.signTypedData as unknown as (a: Record<string, unknown>) => Promise<`0x${string}`>)({ account: address, ...m });
      signed = true;
      return sig;
    },
  };
  const pay = wrapFetchWithPayment(fetch, new x402Client().register(networkId as `${string}:${string}`, new ExactEvmScheme(signer)));
  let res: Response;
  try {
    res = await pay(`${API_URL}${path}`, initFor(method, body));
  } catch (err) {
    if (!signed) throw err;
    throw new MaybeChargedError(
      "The connection dropped after you signed. If the API settled the payment it shows in your wallet's USDC history; if not, nothing was charged.",
    );
  }
  const json = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: { message?: string } }) | null;
  if (!res.ok) throw new NoChargeError(json?.error?.message ?? `The check failed (${res.status}).`);
  if (!json) throw new MaybeChargedError("The check was paid, but its answer could not be read. Its record is on the Ledger page once the batch is written.");
  const header = res.headers.get("payment-response");
  let receipt: Receipt | null = null;
  if (header) {
    try {
      const s = decodePaymentResponseHeader(header) as { payer?: string; transaction?: string; network?: string; amount?: string };
      // `amount` is optional in a settle response; the exact scheme settles the quoted amount.
      const atomic = s.amount ?? terms.amountAtomic;
      receipt = { amountUsd: Number(atomic) / 1e6, payer: s.payer ?? address, network: s.network ?? networkId, transaction: s.transaction ?? null };
    } catch {
      receipt = { amountUsd: terms.amountUsd, payer: address, network: terms.network, transaction: null };
    }
  }
  return { json, receipt };
}
