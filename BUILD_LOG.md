# Build log

## Dec 11, 2026: first pass

Built from AGENT.md. Everything is on Base Sepolia (N8). Nothing has been deployed, funded or registered.

### Done

- **Monorepo**: pnpm, TypeScript strict. `packages/engine` (34 tests), `packages/shared` (4 tests).
- **API** (`apps/api`): free and paid routes, x402 payment middleware, input checked before any 402, a failed check returns 5xx and never settles (N9, tested). Own wallets are counted apart from external payers (N12, tested). Answers are hashed (RFC 8785 + keccak256) and queued for the ledger. 13 tests, including a real `@x402/fetch` client paying `/v1/risk` against the real middleware with a fake facilitator.
- **Ledger** (`contracts`): `VigiliaLedger` plus Foundry tests and a deploy script that refuses any chain but Base Sepolia.
- **Agent demo** (`apps/agent-demo`): one run, three paid calls per stock, prints each 402 and each receipt. Refuses to run unless the API is on Base Sepolia.
- **Scripts**: `verify-feeds` (checks every feed onchain: chain, decimals, description, price, age) and `calibrate` (sets the "still live" age from 14 days of real update gaps).
- **Web** (`apps/web`): the Watch (3D scene behind a poster, with a DOM rail that mirrors every lantern), the stock sheet with the $0.01 quote, the Risk Lab with $0.03 / $0.10 checks, the Ledger page (re-hashes the answer in the browser and reads the `Attested` event from Base), and the agents page. Every payment state from AGENT.md 7.5 is handled. First paint is about 93 KB of gzipped JS; three.js and the wallet code load later.

### Waiting on Val

1. Run `pnpm verify-feeds --from-nav-feeds` on your machine. This environment can't reach mainnet.base.org or Base's API, so `config/feeds.base-mainnet.json` is empty and the site shows no prices until this runs.
2. Run `pnpm calibrate --write` after that.
3. Add the Base sequencer uptime feed address to the feeds file (from Chainlink's docs only, N5).
4. Run the contract tests: `cd contracts && npm install && npm test`. The Solidity compiler download was blocked here, so they haven't run yet.
5. Fund a Sepolia deployer with testnet ETH and deploy the ledger. Put the address in `LEDGER_ADDRESS` and `VITE_LEDGER_ADDRESS`.
6. Fill in `.env`: `X402_PAY_TO`, `ANTHROPIC_API_KEY`, `ATTESTER_PRIVATE_KEY` (testnet ETH only), `OWN_WALLETS`, `DEMO_PRIVATE_KEY` (with test USDC from Circle's faucet).
7. Pick hosting (Railway or similar for the API, Vercel for the site). On Vercel, name the project plainly so the site lands on `vigilia.vercel.app` (or `vigilia-app` / `vigiliaapp` if that's taken). If Vercel still hands out a URL with a random suffix, add the clean `*.vercel.app` name under Project Settings > Domains. Set the root directory to `apps/web`.
8. Decide on mainnet. Nothing moves there without your go-ahead.

### Notes and choices

- Gap risk for the 95% move shows 5.07% where AGENT.md's worked example says 5.08%. It's rounding; the test pins 5.07.
- The ceiling for how old a "live" price may be is 90,720 s (24 h heartbeat + 5%) until `calibrate` replaces it.
- The site talks to an injected browser wallet through viem. wagmi with the Coinbase Wallet connector, bloom and the other postprocessing, and the scroll story on the home page are left for the next pass.
- The web app typechecks and builds, but it hasn't been run against a live API here, because the feeds can't be read from this environment.
- No bot, no posting, nothing on mainnet.

## Dec 11, afternoon

- swapped better-sqlite3 for node's built-in `node:sqlite`. `pnpm install` on windows was trying to compile better-sqlite3 with node-gyp, which isn't on the PC. no native build step now.
- node floor is 22.13 (`.nvmrc` 22). node 20 can't load `node:sqlite`.
- feed check fixes after the first real run on the PC (0 of 14 feeds passed):
  - base lists symbols with a lowercase c (TSLAc). tickers are now the underlying (TSLA), and the raw symbol is kept as `symbol`.
  - the token list comes in pages. it only read the first 100 of ~498 before; it now follows `next_page_token` (sent back as `page_token`). the same goes for nav-feeds. it stops when a page adds nothing new, so if the page parameter name is wrong you'd see a short list, not a hang.
  - a nav feed for a token that isn't in the live list (COIN, on that run) is skipped with a warning and doesn't fail the run.
  - `pnpm calibrate --write` keys liveness by token address; the API was looking it up by ticker. it reads both now.
- verified feed list pushed from the PC run (fc1f5c2): 13 feeds verified, all 498 tokens read, contract tests 13/13.
- dropped the calibrated freshness limits. 3x the median gap would have shown 6 of 13 feeds (AAPL, TSLA, NVDA, MSTR, SPCX, ANT) as stale with the market open, since these feeds only update on a 0.5% move or every 24 h. every token now uses the 25.2 h default, and `calibrate --write` prints the per-token numbers but doesn't write them. tradeoff: a feed that really breaks in open hours can take up to a day to show stale.
- first local run against live data (PC): all 13 stocks listed, none stale, but 3–4 had no price on each load. the free base rpc was answering 429 to the burst of separate reads. reads made in the same tick now go out as one Multicall3 call, and a 429 is retried with backoff (4 tries).
- round history: a read that fails for any reason other than a revert (a 429, a timeout) now fails the paid call with a 502 (not charged) instead of quietly answering on a short history.
- home page: on screens 1024px and wider the camera sits left so the ring of lanterns lands to the right of the headline, and the copy has a soft dark scrim behind it.
- recheck on the PC after the batching fix: 13 of 13 priced and LIVE in five checks, no 429s, history loaded for all 13 (122 requests). lanterns no longer behind the headline.
- the camera shift pushed two front-right lanterns off the edge, so the wide view now shifts less (x -1.5) from a bit further back (z 12.5).
- history cap raised from 300 to 1,000 rounds. 300 covered only 3–4 days for ANT, CRCL, MSTR and SNDK, short of the 7-day lookback.
- checked SNDK: the feed reports the token price (share price × multiplier, per Base's B20 spec), so $699.04 with a multiplier of 8 is about $87 a share, in line with where SNDK traded in early December. no change needed.
- Dec 11: added apps/web/vercel.json so deep links like /lab, /proof and /stock/:address load the app on Vercel instead of a 404.
- Dec 11: /v1/advise can run through an Anthropic-compatible gateway (Orbio): ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN, sent as a bearer token. The server-side fallback beta is left out through a gateway. New test in apps/api/test/advisor.test.ts.
- Dec 11: added `pnpm new-wallet` (prints a fresh Base Sepolia test wallet once, saves nothing) and `npm run deploy:sepolia` in contracts (forge prompts for the deployer key, never stored).
- Dec 12: the agent demo now prints the facilitator's reason when a payment is refused (e.g. insufficient_funds).
- Dec 12: new look on branch new-look. Dotted sphere at the centre with the tokenized stocks on a rotating ring around it; palette moved to Base blue, black and white (one red kept for errors and liquidation warnings). Old lantern, armillary, obelisk and sky scene pieces removed.

## Dec 15, 2026: bug-fix pass

A line-by-line review turned up bugs in the engine, API, contract, site and scripts. Fixed:

- **Engine**: a feed that last updated before a weekend or holiday showed STALE right after the reopen; staleness now counts from the later of the last update and the start of the open run. `nextExpectedLiveAt` is null for a paused feed. NEAR_LIQUIDATION now also fires when volatility is unknown and the position is within 12% of liquidation, and a position already past its liquidation price gets its own LIQUIDATABLE_NOW flag. 2028 holidays added (from NYSE rules; confirm against ICE when published).
- **Feeds**: Base's L2 sequencer uptime feed is set (`0xBCF8…6433`, from docs.chain.link, checked onchain), and a sequencer that came back less than an hour ago counts as down. `verify-feeds` checks it too and refreshes the file's note when it writes.
- **API**: free mode no longer counts calls as revenue, and `/v1/stats` only counts calls with a settled payer (N12). `/v1/advise` answers 503 before asking for payment when no advisor is configured, and any advisor failure is a 503, never charged. Malformed model output is rejected. Each free route has its own rate limit; `TRUST_PROXY_HOPS` sets the proxy count. `/v1/stocks` says when a feed read failed instead of showing "no feed". Position inputs have size and decimal limits. Mainnet uses the CDP facilitator with its auth headers. `X402_PAY_TO` refuses the zero address. Concurrent reads of the same feed are shared, and the token list falls back to the last good copy for up to 24 h. The server warns 60 days before the holiday list runs out and shuts down cleanly.
- **Attester**: a batch that reverts is split to find the bad rows, so one bad row can't hold up the rest; failed rows are retried hourly; a row found already onchain gets its tx hash and block filled in.
- **Contract**: refuses a zero request id, a zero token and a route outside 1–4; `renounceOwnership` is disabled. 17 Foundry tests pass. A shared test checks the hand-written ABI and enum order against the Solidity source. **Needs a redeploy** for these checks to apply on Base Sepolia.
- **Site**: the camera no longer jumps back every 30 s poll; layout and field of view follow resizes. The sheet returns focus when it closes. Payment messages say "may have been charged" when the connection drops after signing, the receipt amount no longer reads $0, a payment on the wrong network is refused before signing, and only one Lab pay button holds an open confirm at a time. Chain switching only adds the chain when the wallet doesn't know it. The Ledger page refreshes, and can hash an answer you paste in. Contrast fixes (paused chips, attestation label, primary-button hover, text selection), Latin motto marked `lang="la"`, quieter live regions, and result labels that say "next hour" while the market is open.
- **Scripts**: `calibrate` uses the engine's own rule, reports per feed even if one fails, and `--write` is gone.


## Dec 23, 2026: security fixes

A security review of the repo listed 21 findings. The Dec 15 pass had closed one and parts of others. This closes the rest in code. What changed, and why:

- **One payment, one check**: x402 collects last, so a signed payment has to be claimed before the work starts. Every paid request now goes through a payment desk (`apps/api/src/payments.ts`): one running check per wallet, two tries per payment, three unpaid advisories an hour per wallet, and a daily cap on Claude calls that counts failed ones too. Everything that can fail for free now fails before Claude is called.
- **The books match the money**: the answer is stored before the payment is collected and released once the money has moved, so a caller who hangs up is still recorded and can fetch the answer. When the payment service times out, the API says "not known yet", not "not charged", and asks the USDC contract what happened.
- **Positions are private**: the public list shows hashes, the token and the hour. The answer opens only with its `answerKey`. Each answer has a random `salt`, so its public hash can't be guessed at. Records from before today stay on the ledger and still verify; the three from our own test wallet stay open.
- **The Ledger page checks the API instead of trusting it**: it works out the record's id hash itself, reads only the ledger contracts built into the site, and refuses an answer that belongs to another record.
- **The site only signs what was confirmed**: network, token, price, recipient, amount and expiry are compared right before the wallet opens. After an error it looks the payment up before it says anything about money.
- **Settings**: a missing receiving address, half a ledger setup, a mistyped own wallet or an http:// address stops the start-up. Free answers need `ALLOW_UNPAID=1`, which production refuses.
- **Advisory figures**: every number in Claude's note is compared with the engine's output. A note with any other number isn't sent or charged for.
- **Price checks**: a check that couldn't run is said in the answer. Days when the exchanges close early (tomorrow is one) now freeze at 17:00 ET.
- **Logs**: errors keep an address's host and drop the rest, since RPC keys live in the path. Failed paid calls are logged with their cause. Lines with `alert` need a person: uncollected payments, a full advisory day, ledger entries that wait, a ledger wallet running dry.
- **Smaller**: no `@coinbase/x402` (about 55 packages, one with a known flaw), security headers on the site, one rate limit for all paid routes together, the demo spends test USDC only and at most $0.10 a call, and no key goes on a command line.
- **Checks on every pull request**: tests (153) and types, contract tests (20), every page of the built site opened in Chrome under Vercel's headers, known flaws in packages, leaked keys.

**Waiting on Val**: redeploy the ledger with the owner key (README, "the ledger") for the contract's own checks to apply. Set a spend limit on the Claude key.
