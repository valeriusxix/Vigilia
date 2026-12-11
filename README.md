# Vigilia
tokenized stocks trade 24/7 on base,their price feeds doesn't. vigilia keeps watch on that gap: is the price live or frozen, how far could it move before the open, and what does that do to your position. agents pay a few cents a call over x402.

*Dum mercatus dormit, vigilamus.* While the market sleeps, we keep watch.

## what's in here

| | |
|---|---|
| `apps/api` | the paid API. express + x402. free routes for the watch list and the ledger, paid routes for quote ($0.01), risk ($0.03) and advise ($0.10). a check that fails returns 5xx and you're not charged. |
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
pnpm calibrate --write               # sets how old a "live" price is allowed to be
pnpm dev:api                         # http://localhost:8402
pnpm dev:web                         # http://localhost:5173
```

no `X402_PAY_TO` → the paid routes answer for free (local only, it refuses to start that way in production).
no `ANTHROPIC_API_KEY` (or `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` for a gateway like orbio) → `/v1/advise` says the advisory is unavailable and doesn't charge.
no `LEDGER_ADDRESS` / `ATTESTER_PRIVATE_KEY` → answers still work, they just aren't written onchain.

the ledger:

```bash
cd contracts && npm install && npm test
ATTESTER_ADDRESS=0x... node node_modules/@foundry-rs/forge/bin.mjs script script/Deploy.s.sol \
  --rpc-url https://sepolia.base.org --account <your keystore> --broadcast
```

putting the site on vercel: root directory `apps/web`, project name `vigilia` so the url is `vigilia.vercel.app`. if vercel gives it a random suffix anyway, add the clean `*.vercel.app` name under Project Settings > Domains.

the agent demo (its wallet needs test USDC, and its address goes in `OWN_WALLETS` so it never counts as real usage):

```bash
DEMO_PRIVATE_KEY=0x... pnpm demo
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
