// Browser wallet and x402 payments. Loaded on demand so viem and x402 stay out of the first paint.
// Signer shape checked against @x402/evm 2.34.0: ClientEvmSigner = { address, signTypedData }.
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createPublicClient, createWalletClient, custom, erc20Abi, http, type EIP1193Provider, type WalletClient } from "viem";
import { base, baseSepolia } from "viem/chains";
import { ANSWER_KEY_HEADER } from "@vigilia/shared/constants";
import { API_URL, CHAIN } from "./api";
import { checkSigning, checkTerms, TermsError, type Signed, type Terms } from "./paymentCheck";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export const chain = CHAIN === "base" ? base : baseSepolia;
export const networkId = `eip155:${chain.id}`;
export const publicClient = createPublicClient({ chain, transport: http() });

/** USDC's own record of a signed payment (EIP-3009). */
const authorizationStateAbi = [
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
] as const;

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

export type Receipt = { amountUsd: number; payer: string; network: string; transaction: string | null };
export type { Terms };

/** 32 random bytes as base64url: the secret that opens this answer again (see ANSWER_KEY_HEADER). */
export function newAnswerKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function initFor(method: "GET" | "POST", body: unknown, answerKey?: string): RequestInit {
  return {
    method,
    headers: {
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(answerKey ? { [ANSWER_KEY_HEADER]: answerKey } : {}),
    },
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
    const terms: Terms = { amountAtomic: a.amount, amountUsd: Number(a.amount) / 1e6, payTo: a.payTo as `0x${string}`, asset: a.asset as `0x${string}`, network: a.network };
    checkTerms(terms, path, networkId);
    return terms;
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) throw new Error(json.error?.message ?? `Request failed (${res.status})`);
  return { free: true, json }; // payments switched off on this API (local dev)
}

export async function usdcBalance(address: `0x${string}`, asset: `0x${string}`): Promise<bigint> {
  return publicClient.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [address] });
}

export type Paid = { json: Record<string, unknown>; receipt: Receipt | null };

/** A payment that was signed and then got no clean answer: what is needed to find out what became of it. */
export type Unresolved = {
  signed: Signed;
  answerKey: string;
  terms: Terms;
  reason: string;
  /** The API answered with its own error and said it did not collect. Still checked against the chain. */
  apiSaysUncharged: boolean;
};

/** The payment was signed, then something broke before the answer came back. Its fate has to be looked up. */
export class UnresolvedPaymentError extends Error {
  constructor(readonly payment: Unresolved) {
    super(payment.reason);
  }
}

/** Sign and pay. The x402 client signs an EIP-3009 authorization; the API settles only on success. */
export async function payAndCall(path: string, method: "GET" | "POST", body: unknown, address: `0x${string}`, terms: Terms): Promise<Paid> {
  if (!wallet) throw new Error("Connect a wallet first.");
  const w = wallet;
  const answerKey = newAnswerKey();
  const state: { signed: Signed | null } = { signed: null };
  const signer = {
    address,
    signTypedData: async (m: { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }) => {
      const checked = checkSigning(m, terms, address, chain.id);
      const sig = await (w.signTypedData as unknown as (a: Record<string, unknown>) => Promise<`0x${string}`>)({ account: address, ...m });
      state.signed = checked;
      return sig;
    },
  };
  const unresolved = (reason: string, apiSaysUncharged = false) => new UnresolvedPaymentError({ signed: state.signed!, answerKey, terms, reason, apiSaysUncharged });
  const pay = wrapFetchWithPayment(fetch, new x402Client().register(networkId as `${string}:${string}`, new ExactEvmScheme(signer)));
  let res: Response;
  try {
    res = await pay(`${API_URL}${path}`, initFor(method, body, answerKey));
  } catch (err) {
    if (!state.signed) throw signingError(err);
    throw unresolved("The connection dropped after you signed.");
  }
  const json = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: { code?: string; message?: string } }) | null;
  if (!state.signed) throw new Error(json?.error?.message ?? `The check failed (${res.status}).`);
  if (!res.ok) {
    // A 402 after signing means the payment check refused it; its reason rides in PAYMENT-REQUIRED.
    const again = res.status === 402 ? refusalReason(res.headers.get("payment-required")) : null;
    const code = json?.error?.code;
    throw unresolved(json?.error?.message ?? again ?? `The check failed (${res.status}).`, code !== undefined && code !== "PAYMENT_UNCONFIRMED");
  }
  if (!json) throw unresolved("The answer could not be read.");
  return { json, receipt: receiptFrom(res.headers.get("payment-response"), address, terms) };
}

function refusalReason(header: string | null): string | null {
  if (!header) return null;
  try {
    const { error } = decodePaymentRequiredHeader(header) as { error?: string };
    return error ? `The payment service did not accept this payment (${error.replace(/_/g, " ")}).` : null;
  } catch {
    return null;
  }
}

/** x402 wraps what the signer threw; show our own words when the terms changed. */
function signingError(err: unknown): unknown {
  for (let e = err as { cause?: unknown } | undefined, depth = 0; e && depth < 5; e = e.cause as typeof e, depth++) if (e instanceof TermsError) return e;
  return err;
}

function receiptFrom(header: string | null, payer: string, terms: Terms): Receipt | null {
  if (!header) return null;
  try {
    const s = decodePaymentResponseHeader(header) as { payer?: string; transaction?: string; network?: string; amount?: string };
    // `amount` is optional in a settle response; the exact scheme settles the quoted amount.
    return { amountUsd: Number(s.amount ?? terms.amountAtomic) / 1e6, payer: s.payer ?? payer, network: s.network ?? networkId, transaction: s.transaction ?? null };
  } catch {
    return { amountUsd: terms.amountUsd, payer, network: terms.network, transaction: null };
  }
}

export type Fate =
  | { k: "answered"; paid: Paid }
  /** The money moved, and the API has no answer to show for it (yet). */
  | { k: "charged" }
  /** Unused so far, but the signature is still good until `until`. */
  | { k: "open"; until: Date }
  | { k: "not-charged" }
  | { k: "unknown" };

/** Expired unused, with a minute for a transaction sent at the last moment. */
const EXPIRY_GRACE_SECONDS = 60;

/**
 * What became of a payment that got no clean answer. First ask the API for the answer it may have
 * stored, then ask USDC itself whether the signature was used. "No charge" is only ever said when
 * the chain says the payment expired unused.
 */
export async function resolvePayment(p: Unresolved, nowSec = () => Math.floor(Date.now() / 1000)): Promise<Fate> {
  const stored = await fetch(`${API_URL}/v1/answer`, { headers: { accept: "application/json", [ANSWER_KEY_HEADER]: p.answerKey }, cache: "no-store" }).catch(() => null);
  if (stored?.ok) {
    const json = (await stored.json().catch(() => null)) as Record<string, unknown> | null;
    if (json) return { k: "answered", paid: { json, receipt: { amountUsd: p.terms.amountUsd, payer: p.signed.payer, network: p.terms.network, transaction: null } } };
  }
  const asked = nowSec();
  let used: boolean;
  try {
    used = await publicClient.readContract({ address: p.signed.asset, abi: authorizationStateAbi, functionName: "authorizationState", args: [p.signed.payer, p.signed.nonce] });
  } catch {
    return { k: "unknown" };
  }
  if (used) return { k: "charged" };
  return asked > p.signed.validBefore + EXPIRY_GRACE_SECONDS ? { k: "not-charged" } : { k: "open", until: new Date((p.signed.validBefore + EXPIRY_GRACE_SECONDS) * 1000) };
}
