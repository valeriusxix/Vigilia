// x402 wiring (AGENT.md 9.2), checked against @x402/* 2.34.0 source:
// the response is buffered, settlement runs after the handler, and a handler that throws
// or ends with status >= 400 cancels settlement (N9).
import { createFacilitatorConfig } from "@coinbase/x402";
import { HTTPFacilitatorClient, type FacilitatorClient, type FacilitatorConfig } from "@x402/core/server";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ROUTES } from "@vigilia/shared";
import type { RequestHandler, Response } from "express";

export type Network = "eip155:8453" | "eip155:84532";

/**
 * Which facilitator settles payments. Testnet uses the public x402.org facilitator (no auth).
 * Mainnet uses Coinbase's CDP facilitator, which signs every request with the CDP API key
 * (AGENT.md 9.2); without the key it answers 401 and nothing could ever settle.
 */
export function facilitatorConfig(opts: {
  network: Network;
  url: string;
  cdp?: { apiKeyId?: string; apiKeySecret?: string };
}): FacilitatorConfig {
  if (opts.network === "eip155:8453") {
    if (!opts.cdp?.apiKeyId || !opts.cdp.apiKeySecret) throw new Error("mainnet payments need CDP_API_KEY_ID and CDP_API_KEY_SECRET");
    return createFacilitatorConfig(opts.cdp.apiKeyId, opts.cdp.apiKeySecret);
  }
  return { url: opts.url };
}

export function buildPaymentMiddleware(opts: {
  network: Network;
  payTo: `0x${string}`;
  facilitator: FacilitatorClient | FacilitatorConfig | string;
  syncOnStart?: boolean;
}): RequestHandler {
  const f = opts.facilitator;
  const facilitator: FacilitatorClient =
    typeof f === "string" ? new HTTPFacilitatorClient({ url: f }) : "verify" in f ? f : new HTTPFacilitatorClient(f);
  const server = new x402ResourceServer(facilitator).register(opts.network, new ExactEvmScheme());
  const paid = (price: string, description: string) => ({
    accepts: [{ scheme: "exact", price, network: opts.network, payTo: opts.payTo }],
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

export interface Settlement {
  payer: string | null;
  transaction: string | null;
  network: string | null;
  amount: string | null;
}

/** Read what x402 settled, from the PAYMENT-RESPONSE header it sets on success. */
export function readSettlement(res: Response): Settlement | null {
  const raw = res.getHeader("PAYMENT-RESPONSE") ?? res.getHeader("payment-response") ?? res.getHeader("X-PAYMENT-RESPONSE");
  if (typeof raw !== "string") return null;
  try {
    const s = decodePaymentResponseHeader(raw) as { success?: boolean; payer?: string; transaction?: string; network?: string; amount?: string };
    if (!s.success) return null;
    return { payer: s.payer?.toLowerCase() ?? null, transaction: s.transaction ?? null, network: s.network ?? null, amount: s.amount ?? null };
  } catch {
    return null;
  }
}
