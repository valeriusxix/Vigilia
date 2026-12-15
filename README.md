# Vigilia
tokenized stocks trade 24/7 on base, their price feeds don't. vigilia keeps watch on that gap: is the price live or frozen, how far could it move before the open, and what does that do to your position. agents pay a few cents a call over x402.

*Dum mercatus dormit, vigilamus.* While the market sleeps, we keep watch.

## live

- site: https://vigiliaapp.vercel.app
- API: https://vigilia-api.up.railway.app (`/llms.txt`, `/openapi.json`, `/v1/stats`)
- ledger: `VigiliaLedger` on Base Sepolia at [`0xE3bb12f247054547F4EEe793C3Ce94DB7526135e`](https://sepolia.basescan.org/address/0xE3bb12f247054547F4EEe793C3Ce94DB7526135e)
- payments: x402 in USDC on Base Sepolia, received at [`0x7c5fb4313104f0dff21ef93964c73d72b40bcf9d`](https://sepolia.basescan.org/address/0x7c5fb4313104f0dff21ef93964c73d72b40bcf9d)
- every paid answer is hashed and written to the ledger; the site's Ledger page re-hashes it in your browser and checks it against base. `/v1/stats` splits our own test calls from outside ones, so our testing never counts as usage.

## built this season (dec 10 to 12)

everything in this repo was written during stocks maxxing, dec 10 to 12 2026: the API, the x402 paywall, the risk engine, the ledger contract, the site, the agent demo and the feed checks. the commit history shows it.

what came before: the idea of a position-risk desk with plain-language advice comes from my earlier project LEAPS AI (crypto options). no LEAPS AI code is in here; the engine was rebuilt for tokenized stocks, around the risk that's new to them: the token trades all weekend while its price feed holds friday's close.

## what's in here

| | |
|---|---|
| `apps/api` | the paid API. express + x402. free routes for the watch list and the ledger, paid routes for quote ($0.01), risk ($0.03) and advise ($0.10). a check that fails returns a 4xx or 5xx and you're not charged. |
| `apps/web` | the site. a 3D watch over the tokenized stocks, a risk lab, a ledger page that re-hashes every answer in your browser and checks it against base, and a page for agents. |
| `apps/agent-demo` | a tiny agent that pays the API end to end with test USDC. runs once, prints every 402 and every receipt. |
| `packages/engine` | the math: feed status, market calendar, volatility, gap risk, liquidation numbers. no network, fully tested. |
| `packages/shared` | schemas, constants, the canonical JSON hash and the ledger ABI. the API and the site use the same code. |
| `contracts` | `VigiliaLedger`, the onchain record of every paid answer (Base Sepolia). |
| `scripts` | `verify-feeds` and `calibrate`, run these before trusting any number. |
| `config` | the feed list and the market calendar. |

## run it

needs node 22.13+ and pnpm 10.

```bash
pnpm install
cp .env.example .env        # fill in what you have, everything else stays off
pnpm verify-feeds --from-nav-feeds   # pulls the feed list from Base's API and checks each feed onchain
pnpm calibrate                       # prints how often each feed updates (report only: every token uses the 25 h freshness default)
pnpm dev:api                         # http://localhost:8402
pnpm dev:web                         # http://localhost:5173
```

no `X402_PAY_TO` → the paid routes answer for free (local only, it refuses to start that way in production).
no `ANTHROPIC_API_KEY` (or `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` for a gateway like orbio) → `/v1/advise` says the advisory is unavailable and doesn't charge.
no `LEDGER_ADDRESS` / `ATTESTER_PRIVATE_KEY` → answers still work, they just aren't written onchain.
`X402_PAY_TO` must be a real address you control: the zero address is refused, since payments sent there are burned.
`TRUST_PROXY_HOPS` is how many proxies sit in front of the API (1 behind railway alone, 2 if the site reaches it through a vercel rewrite). rate limits key on the client IP, so get this right.
on mainnet (`NETWORK_MODE=mainnet`, only with Val's go-ahead) payments settle through coinbase's CDP facilitator, signed with `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET`.

the ledger:

```bash
pnpm new-wallet "attester"           # prints a fresh test wallet once, saves nothing
cd contracts && npm install && npm test
ATTESTER_ADDRESS=0x... npm run deploy:sepolia   # asks for the deployer key in a hidden prompt
```

then set `LEDGER_ADDRESS` and `ATTESTER_PRIVATE_KEY` on the API, and `VITE_LEDGER_ADDRESS` on the site. to verify the source on basescan: `BASESCAN_API_KEY=... npm run verify:sepolia -- <address> src/VigiliaLedger.sol:VigiliaLedger`.

the ledger at the address above is the dec 12 build. the current contract also refuses a zero request id, a zero token and a route outside 1 to 4, and can't be renounced; those checks only apply once it's redeployed.

putting the site on vercel: root directory `apps/web`, project name `vigilia`, with the clean name `vigiliaapp.vercel.app` added under Project Settings > Domains. set `VITE_API_URL` to the API's address.

the agent demo (its wallet needs test USDC, and its address goes in `OWN_WALLETS` so it never counts as real usage):

```bash
DEMO_PRIVATE_KEY=0x... VIGILIA_API_URL=https://vigilia-api.up.railway.app DEMO_TOKENS=1 pnpm demo
```

## tests

```bash
pnpm test        # engine, shared, api (incl. a real x402 client paying end to end)
pnpm typecheck
```

## for agents

`GET /llms.txt` and `GET /openapi.json` on the API host. no keys, no sign-up, just x402.

---

not investment advice. vigilia reads public onchain data only. coinbase tokenized stocks are available only to eligible persons outside the united states. built on base.
