# Vigilia
tokenized stocks trade 24/7 on base, their price feeds don't. vigilia keeps watch on that gap: is the price live or frozen, how far could it move before the open, and what does that do to your position. agents pay a few cents a call over x402.

*Dum mercatus dormit, vigilamus.* While the market sleeps, we keep watch.

## live

- site: https://vigiliaapp.vercel.app
- API: https://vigilia-api.up.railway.app (`/llms.txt`, `/openapi.json`, `/v1/stats`)
- ledger: `VigiliaLedger` on Base Sepolia at [`0xE3bb12f247054547F4EEe793C3Ce94DB7526135e`](https://sepolia.basescan.org/address/0xE3bb12f247054547F4EEe793C3Ce94DB7526135e)
- payments: x402 in USDC on Base Sepolia, received at [`0x7c5fb4313104f0dff21ef93964c73d72b40bcf9d`](https://sepolia.basescan.org/address/0x7c5fb4313104f0dff21ef93964c73d72b40bcf9d)
- every paid answer is hashed and written to the ledger; the site's Ledger page re-hashes your copy in your browser and checks it against the contract on base, not against our API. `/v1/stats` splits our own test calls from outside ones, so our testing never counts as usage.

## built this season (dec 10 to 12)

everything in this repo was written during stocks maxxing, dec 10 to 12 2026: the API, the x402 paywall, the risk engine, the ledger contract, the site, the agent demo and the feed checks. the commit history shows it.

what came before: the idea of a position-risk desk with plain-language advice comes from my earlier project LEAPS AI (crypto options). no LEAPS AI code is in here; the engine was rebuilt for tokenized stocks, around the risk that's new to them: the token trades all weekend while its price feed holds friday's close.

## what's in here

| | |
|---|---|
| `apps/api` | the paid API. express + x402. free routes for the watch list and the ledger, paid routes for quote ($0.01), risk ($0.03) and advise ($0.10). a check that fails returns a 4xx or 5xx and you're not charged. if a payment's fate isn't known yet, it says that instead, and your answer key gets the answer once it is. |
| `apps/web` | the site. a 3D watch over the tokenized stocks, a risk lab, a ledger page that re-hashes your answer in your browser and checks it against base, and a page for agents. |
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

the API won't start on a half-finished setup, so nothing gets switched off by accident:

- **payments:** set `X402_PAY_TO` to an address you control (the zero address is refused, payments sent there are burned). on your own machine you can set `ALLOW_UNPAID=1` instead and the paid routes answer for free. production refuses that.
- **ledger:** set both `ATTESTER_PRIVATE_KEY` and `LEDGER_ADDRESS`, or `ALLOW_NO_LEDGER=1` to run without it. answers then say they're not on the ledger.
- **advisory:** no `ANTHROPIC_API_KEY` (or `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` for a gateway like orbio) → `/v1/advise` says it's unavailable before asking for a payment.
- **the claude bill:** `ADVISE_DAILY_LIMIT` (100) and `ADVISE_DAILY_LIMIT_PER_WALLET` (20) cap claude calls in any 24 hours, failed ones included. set a spend limit on the key itself too.
- **addresses:** every outside address must be https, and `OWN_WALLETS` must be full 0x addresses.
- **proxies:** `TRUST_PROXY_HOPS` is 1 behind railway and 0 with nothing in front. anything higher is read as 1, since the API can be reached directly and a caller could then pick the address it's rate limited under. for the same reason the site calls the API at its own address, never through a vercel rewrite.

on mainnet (`NETWORK_MODE=mainnet`, only with Val's go-ahead) payments settle through coinbase's CDP facilitator, signed with `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET`.

the ledger:

```bash
pnpm new-wallet "attester"           # prints a fresh test wallet once, saves nothing
cd contracts && npm install && npm test
ATTESTER_ADDRESS=0x... npm run deploy:sepolia   # asks for the owner key in a hidden prompt
```

the owner key deploys and then stays offline. the attester key is a different one and lives on the API. the script refuses to use one key for both, because then a leaked server key could never be locked out. to verify the source on basescan, put `BASESCAN_API_KEY` in `contracts/.env` (git ignores it) and run `npm run verify:sepolia -- <address> src/VigiliaLedger.sol:VigiliaLedger`.

the ledger at the address above is the dec 12 build. the current contract also refuses a zero request id, a zero token and a route outside 1 to 4, and can't be renounced. those checks only apply once it's redeployed. moving to a new contract, in this order, so older answers keep verifying:

1. deploy it as above, with the attester's address (not its key) in `ATTESTER_ADDRESS`.
2. add the new address to the end of `KNOWN_LEDGERS` in `packages/shared/src/constants.ts` and merge that. never remove an old one.
3. set `VITE_LEDGER_ADDRESS` on the site and `LEDGER_ADDRESS` on the API to the new address.
4. pay for one check, wait for "confirmed", and look it up on the Ledger page. then look up an old one.

putting the site on vercel: root directory `apps/web`, project name `vigilia`, with the clean name `vigiliaapp.vercel.app` added under Project Settings > Domains. set `VITE_API_URL` to the API's address.

the agent demo (its wallet needs test USDC, and its address goes in `OWN_WALLETS` so it never counts as real usage). put `DEMO_PRIVATE_KEY` in `.env`, never on the command line, where your shell keeps it in its history:

```bash
VIGILIA_API_URL=https://vigilia-api.up.railway.app DEMO_TOKENS=1 pnpm demo
```

it only pays on Base Sepolia, and never more than $0.10 a call, whatever the API asks for.

## tests

```bash
pnpm test        # engine, shared, api (incl. a real x402 client paying end to end), site
pnpm typecheck
cd contracts && npm test
```

github runs all of that on every pull request. it also opens every page of the built site in chrome under the headers vercel sends, checks every package against known flaws and scans for leaked keys.

## what's stored, and who can see it

- an answer holds the position you typed in. it's kept so you can fetch it again and check it against the ledger.
- each answer comes with an `answerKey`. only that key opens the answer again (`GET /v1/answer` with an `X-Answer-Key` header). we store a hash of the key, not the key. the site keeps yours for as long as the tab is open, so save the answer if you'll want it later.
- the public list and the ledger show hashes, the token, the route and the feed reading. no position, no wallet, no request id, and only the hour. every answer has a random `salt` in it, so nobody can guess a position by hashing likely ones.
- your payment itself is public on base, like any USDC transfer.

## for agents

`GET /llms.txt` and `GET /openapi.json` on the API host. no keys, no sign-up, just x402.

---

not investment advice. vigilia reads public onchain data only. coinbase tokenized stocks are available only to eligible persons outside the united states. built on base.
