// What the wallet is asked to sign must be what the customer saw and agreed to. The API sends its
// terms twice (once to show, once to sign), so the second copy is compared field by field, and both
// are held to the published price, token and network. Pure functions, so they can be tested alone.
import { CAIP2, ROUTES, USDC } from "@vigilia/shared/constants";

export type Terms = { amountAtomic: string; amountUsd: number; payTo: `0x${string}`; asset: `0x${string}`; network: string };

/** What was signed: enough to ask USDC later whether it was used. */
export type Signed = { payer: `0x${string}`; nonce: `0x${string}`; validBefore: number; asset: `0x${string}` };

export class TermsError extends Error {}

const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();

/** The published price of a route in USDC's smallest unit. */
export function priceAtomic(path: string): string | null {
  const route = Object.values(ROUTES).find((r) => r.path === path.split("?")[0]);
  return route ? String(Math.round(route.priceUsd * 1e6)) : null;
}

/** Terms are shown to the customer only when they match what this site was built to pay. */
export function checkTerms(terms: Terms, path: string, networkId: string): void {
  if (terms.network !== networkId) throw new TermsError(`The API asks for payment on ${terms.network}, but this site pays on ${networkId}. Nothing was signed.`);
  const usdc = networkId === CAIP2.base ? USDC[CAIP2.base] : USDC[CAIP2.baseSepolia];
  if (!same(terms.asset, usdc)) throw new TermsError("The API asks for payment in a token other than USDC. Nothing was signed.");
  if (terms.amountAtomic !== priceAtomic(path)) throw new TermsError("The API asks for a different price than the one published for this check. Nothing was signed.");
}

/** No honest payment needs to stay valid longer than this. */
const MAX_VALID_SECONDS = 15 * 60;

/** Runs right before the wallet opens. Throws unless this is exactly the payment that was confirmed. */
export function checkSigning(
  m: { domain: Record<string, unknown>; primaryType: string; message: Record<string, unknown> },
  confirmed: Terms,
  payer: `0x${string}`,
  chainId: number,
  nowSec = Math.floor(Date.now() / 1000),
): Signed {
  const { domain, message } = m;
  const changed =
    m.primaryType !== "TransferWithAuthorization"
      ? "kind of payment"
      : Number(domain.chainId) !== chainId
        ? "network"
        : !same(domain.verifyingContract, confirmed.asset)
          ? "token"
          : !same(message.to, confirmed.payTo)
            ? "recipient"
            : String(message.value) !== confirmed.amountAtomic
              ? "amount"
              : !same(message.from, payer)
                ? "paying wallet"
                : !(Number(message.validBefore) <= nowSec + MAX_VALID_SECONDS)
                  ? "time the payment stays valid"
                  : null;
  if (changed) throw new TermsError(`The API changed the ${changed} after you confirmed it, so nothing was signed.`);
  return { payer, nonce: message.nonce as `0x${string}`, validBefore: Number(message.validBefore), asset: confirmed.asset };
}
