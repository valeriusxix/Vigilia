import { ANSWER_KEY_HEADER, DISCLAIMER, PRODUCT_NAME, ROUTES } from "@vigilia/shared";

export function llmsTxt(): string {
  return `# ${PRODUCT_NAME}

> Risk reads for tokenized stocks on Base, paid per call over x402 in USDC.

Stock tokens on Base trade all week. Their Chainlink price feeds follow a 24/5 session (Sunday 20:00 to Friday 20:00 New York time, closed on exchange holidays, and from 17:00 on early-close days), so over the weekend and on holidays the price you see is frozen. ${PRODUCT_NAME} tells you whether a token's price is LIVE, FROZEN, STALE or PAUSED, how far it could jump when the market reopens, and what that jump does to a position (collateral, debt, liquidation price).

## Free
- GET /v1/stocks: supported tokens and their feed status
- GET /v1/answer: a paid answer again, with its key in the ${ANSWER_KEY_HEADER} header
- GET /v1/attestations: the most recent attestations (hashes and status, never the answers)
- GET /v1/attestations/{id}: the onchain record for one paid answer, by request id or its hash
- GET /openapi.json: full schema
- GET /v1/stats: paid calls, external payers apart from our own wallets

## Paid (x402, exact scheme, USDC)
- GET ${ROUTES.quote.path}?token=0x...: ${ROUTES.quote.price}. Price, status, gap risk.
- POST ${ROUTES.risk.path}: ${ROUTES.risk.price}. Body {"token":"0x...","amountTokens":"10","debtUsd":"500","liquidationLtv":"0.8"} (debtUsd and liquidationLtv are optional, but go together). Adds position risk.
- POST ${ROUTES.advise.path}: ${ROUTES.advise.price}. Same body. Adds a short written read.

Call without payment to get a 402 with a PAYMENT-REQUIRED header, pay, then retry with PAYMENT-SIGNATURE. One payment buys one check, and each wallet runs one check at a time. A call that fails returns a 4xx or 5xx status and is not charged, with one exception: 502 with code PAYMENT_UNCONFIRMED means the payment service did not answer in time and the payment may still go through. Ask GET /v1/answer before you pay again.

Send your own random ${ANSWER_KEY_HEADER} (32 to 128 letters, digits, - or _, new for every call) with a paid call and you can fetch the answer even if the connection drops. Without one, the key comes back as attestation.answerKey.

## What is stored and who sees it
Vigilia stores each paid answer, including the position in it, so it can be fetched again with its key. Besides Vigilia, only someone with the key can read it. The public ledger and lists hold a hash of the answer, the token, the route, the price reading and the time. For /v1/advise, the risk numbers for your position (not your wallet address) are sent to Claude, directly or through a gateway.

Every paid answer carries an attestation: a keccak256 hash of the canonical JSON body, written in batches to a ledger contract on Base Sepolia. The body includes a random salt, so the hash gives nothing away.

${DISCLAIMER}
`;
}
