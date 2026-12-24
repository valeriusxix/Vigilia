// x402 wiring (AGENT.md 9.2), checked against @x402/* 2.34.0 source:
// the response is buffered, settlement runs after the handler, and a handler that throws
// or ends with status >= 400 cancels settlement (N9).
//
// Collecting last means a signed payment stays good until then, so every step reports to the
// PaymentDesk (payments.ts), which lets one payment do one piece of work and keeps the books.
import { HTTPFacilitatorClient, type FacilitatorClient, type FacilitatorConfig } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { PAYMENT_TIMEOUT_SECONDS, ROUTES } from "@vigilia/shared";
import type { RequestHandler } from "express";
import { CDP_FACILITATOR_URL, cdpFacilitator } from "./cdpAuth";
import { callContext, describePayment, type PaymentDesk } from "./payments";

export type Network = "eip155:8453" | "eip155:84532";

export const TESTNET_FACILITATOR_URL = "https://x402.org/facilitator";
/** The facilitator says who has paid, so only services known for a network may answer for it. */
const KNOWN_FACILITATORS: Record<Network, readonly string[]> = {
  "eip155:84532": [TESTNET_FACILITATOR_URL, "https://www.x402.org/facilitator"],
  "eip155:8453": [CDP_FACILITATOR_URL],
};

/**
 * Which facilitator settles payments. Testnet uses the public x402.org facilitator (no auth).
 * Mainnet uses Coinbase's CDP facilitator, which signs every request with the CDP API key
 * (AGENT.md 9.2); without the key it answers 401 and nothing could ever settle.
 */
export function facilitatorConfig(opts: {
  network: Network;
  /** Leave out for the network's own default. */
  url?: string;
  cdp?: { apiKeyId?: string; apiKeySecret?: string };
}): FacilitatorConfig {
  const known = KNOWN_FACILITATORS[opts.network];
  const url = (opts.url ?? known[0]!).replace(/\/+$/, "");
  if (!known.includes(url)) throw new Error(`X402_FACILITATOR_URL is not a known payment service for ${opts.network}. Use ${known.join(" or ")}, or leave it empty.`);
  if (opts.network === "eip155:8453") {
    if (!opts.cdp?.apiKeyId || !opts.cdp.apiKeySecret) throw new Error("mainnet payments need CDP_API_KEY_ID and CDP_API_KEY_SECRET");
    return cdpFacilitator(opts.cdp.apiKeyId, opts.cdp.apiKeySecret);
  }
  return { url };
}

export interface PaymentOptions {
  network: Network;
  payTo: `0x${string}`;
  facilitator: FacilitatorClient | FacilitatorConfig | string;
  syncOnStart?: boolean;
}

/**
 * A settle answer that proves the money did not move: refused, no transaction, and for a reason that
 * holds before anything is sent. Every other failure (a timeout, a pending or reverted transaction,
 * a nonce that turns out to be used) proves nothing, so the payment desk asks the chain instead.
 */
export const certainlyNotCharged = (r: { success: boolean; transaction?: string; errorReason?: string } | undefined): boolean =>
  r !== undefined &&
  !r.success &&
  !r.transaction &&
  /insufficient_(funds|balance)|signature|valid_before|expired/.test(r.errorReason ?? "") &&
  !/nonce|used|pending/.test(r.errorReason ?? "");

export function buildPaymentMiddleware(opts: PaymentOptions & { desk: PaymentDesk }): RequestHandler {
  const f = opts.facilitator;
  const { desk } = opts;
  const facilitator: FacilitatorClient =
    typeof f === "string" ? new HTTPFacilitatorClient({ url: f }) : "verify" in f ? f : new HTTPFacilitatorClient(f);
  const server = new x402ResourceServer(facilitator).register(opts.network, new ExactEvmScheme());

  // x402 only warns when this hook throws and then runs the handler anyway, so any failure in here
  // has to turn the request away itself.
  server.onAfterVerify(async ({ result, paymentPayload, requirements }) => {
    if (!result.isValid) return;
    const ctx = callContext.getStore();
    try {
      if (!ctx) throw new Error("paid request without a call context");
      const signed = describePayment(requirements.network, paymentPayload.payload);
      const refusal = desk.claim(ctx, {
        ...signed,
        payer: result.payer?.toLowerCase() ?? signed.payer,
        asset: requirements.asset,
        network: requirements.network,
        amount: requirements.amount,
      });
      return refusal ? { abort: true, reason: refusal.code.toLowerCase(), message: refusal.message } : undefined;
    } catch (err) {
      desk.claimFailed(ctx, err);
      return { abort: true, reason: "payment_record_unavailable" };
    }
  });
  server.onVerifiedPaymentCanceled(async () => {
    const ctx = callContext.getStore();
    if (ctx) desk.release(ctx);
  });
  // If this cannot be written down, the hook throws and x402 does not collect.
  server.onBeforeSettle(async () => {
    const ctx = callContext.getStore();
    if (!ctx) throw new Error("payment without a call context");
    desk.settling(ctx);
  });
  server.onAfterSettle(async ({ result }) => {
    const ctx = callContext.getStore();
    if (ctx) desk.settled(ctx, result.transaction || null, result.amount ?? null);
  });
  server.onSettleFailure(async ({ result, error }) => {
    const ctx = callContext.getStore();
    if (ctx) desk.settleFailed(ctx, certainlyNotCharged(result), result?.errorReason ?? error);
  });

  const paid = (price: string, description: string) => ({
    accepts: [{ scheme: "exact", price, network: opts.network, payTo: opts.payTo, maxTimeoutSeconds: PAYMENT_TIMEOUT_SECONDS }],
    description,
    mimeType: "application/json",
  });
  return paymentMiddleware(
    {
      [`GET ${ROUTES.quote.path}`]: paid(ROUTES.quote.price, "Vigilia quote: tokenized-stock price, live or frozen status, gap risk"),
      [`POST ${ROUTES.risk.path}`]: paid(ROUTES.risk.price, "Vigilia position risk for a Coinbase tokenized stock on Base"),
      [`POST ${ROUTES.advise.path}`]: paid(ROUTES.advise.price, "Vigilia risk plus a plain-language advisory"),
    },
    server,
    undefined,
    undefined,
    opts.syncOnStart ?? true,
  ) as unknown as RequestHandler;
}
