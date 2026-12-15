import { DISCLAIMER, PRODUCT_NAME, ROUTES } from "@vigilia/shared";

export function llmsTxt(): string {
  return `# ${PRODUCT_NAME}

> Risk reads for tokenized stocks on Base, paid per call over x402 in USDC.

Stock tokens on Base trade all week. Their Chainlink price feeds follow a 24/5 session (Sunday 20:00 to Friday 20:00 New York time, closed on exchange holidays), so over the weekend and on holidays the price you see is frozen. ${PRODUCT_NAME} tells you whether a token's price is LIVE, FROZEN, STALE or PAUSED, how far it could jump when the market reopens, and what that jump does to a position (collateral, debt, liquidation price).

## Free
- GET /v1/stocks: supported tokens and their feed status
- GET /v1/attestations: the most recent attestations
- GET /v1/attestations/{requestId}: the onchain record for any paid answer
- GET /openapi.json: full schema
- GET /v1/stats: paid calls, external payers apart from our own wallets

## Paid (x402, exact scheme, USDC)
- GET ${ROUTES.quote.path}?token=0x...: ${ROUTES.quote.price}. Price, status, gap risk.
- POST ${ROUTES.risk.path}: ${ROUTES.risk.price}. Body {"token":"0x...","amountTokens":"10","debtUsd":"500","liquidationLtv":"0.8"} (debtUsd and liquidationLtv are optional, but go together). Adds position risk.
- POST ${ROUTES.advise.path}: ${ROUTES.advise.price}. Same body. Adds a short written read.

Call without payment to get a 402 with a PAYMENT-REQUIRED header, pay, then retry with PAYMENT-SIGNATURE. A call that fails returns a 4xx or 5xx status and is never charged.

Every paid answer carries an attestation: a keccak256 hash of the canonical JSON body, written in batches to a ledger contract on Base Sepolia.

${DISCLAIMER}
`;
}
