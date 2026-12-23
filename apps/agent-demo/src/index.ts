// An agent paying for risk, start to finish. Runs once and exits: no loops, no schedules (N12).
// Its wallet must be listed in the API's OWN_WALLETS so these calls never count as traction.
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ANSWER_KEY_HEADER, CAIP2, ROUTES, USDC, type RouteName } from "@vigilia/shared";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { config } from "dotenv";
import { privateKeyToAccount } from "viem/accounts";

// The key goes in .env at the repository's root, which git ignores: never on the command line,
// where the shell keeps it in its history.
config({ path: [resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env"), ".env"], quiet: true });

const API = (process.env.VIGILIA_API_URL ?? "http://localhost:8402").replace(/\/$/, "");
const key = process.env.DEMO_PRIVATE_KEY;
const TOKENS = Number(process.env.DEMO_TOKENS || 2);

const ESC = String.fromCharCode(27);
const dim = (s: string) => `${ESC}[2m${s}${ESC}[0m`;
const gold = (s: string) => `${ESC}[33m${s}${ESC}[0m`;
const line = (label: string, value: string) => console.log(`  ${dim(label.padEnd(12))} ${value}`);

// Each token costs three paid calls, so the count is bounded as well as checked.
if (!Number.isInteger(TOKENS) || TOKENS < 1 || TOKENS > 10) {
  console.error(`DEMO_TOKENS must be a whole number from 1 to 10 (got "${process.env.DEMO_TOKENS}").`);
  process.exit(1);
}

if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
  console.error("Put DEMO_PRIVATE_KEY in .env (a test wallet holding Base Sepolia USDC). It is never printed.");
  process.exit(1);
}

const account = privateKeyToAccount(key as `0x${string}`);
const NETWORK = CAIP2.baseSepolia;
// Base Sepolia only, test USDC only, and never more than the dearest check costs. Whatever the API
// asks for, this client can't sign anything beyond that.
const client = new x402Client().register(NETWORK, new ExactEvmScheme(account)).setSpendControls({ maxAmountPerPayment: ROUTES.advise.price });
const payFetch = wrapFetchWithPayment(fetch, client);

type Stock = { address: string; ticker: string; feed: { status: string } | null };

async function main() {
  const root = (await (await fetch(`${API}/`)).json()) as { network: string };
  // N8: this script never spends real money. Mainnet is refused outright.
  if (root.network !== NETWORK) {
    console.error(`The API is on ${root.network}. The demo only pays on Base Sepolia (${NETWORK}).`);
    process.exit(1);
  }

  console.log(`\n${gold("vigilia")} ${dim("agent demo")}  payer ${account.address}  api ${API}\n`);

  const { stocks } = (await (await fetch(`${API}/v1/stocks`)).json()) as { stocks: Stock[] };
  const picks = stocks.filter((s) => s.feed).slice(0, TOKENS);
  if (picks.length === 0) {
    console.error("No stock with a configured feed yet. Fill config/feeds.base-mainnet.json first.");
    process.exit(1);
  }

  for (const s of picks) {
    console.log(gold(s.ticker) + dim(`  ${s.address}  feed ${s.feed!.status}`));
    await call("quote", "GET", `/v1/quote?token=${s.address}`);
    const body = { token: s.address, amountTokens: "10", debtUsd: "1500", liquidationLtv: "0.8" };
    await call("risk", "POST", "/v1/risk", body);
    await call("advise", "POST", "/v1/advise", body);
    console.log();
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

function headlineOf(json: Json): string {
  if (json.advisory?.headline) return json.advisory.headline;
  if (json.position) {
    return `value $${json.position.valueUsd}, liquidation ${json.position.liquidationPrice ?? "n/a"}, band ${json.gapRisk?.band ?? "?"}`;
  }
  return `price $${json.feed?.price ?? "?"}, ${json.feed?.status}, band ${json.gapRisk?.band ?? "?"}`;
}

async function call(name: RouteName, method: "GET" | "POST", path: string, body?: unknown) {
  // Our own key for the answer: if the connection drops after paying, the answer can still be fetched.
  const answerKey = randomBytes(32).toString("base64url");
  const init: RequestInit = {
    method,
    headers: { accept: "application/json", [ANSWER_KEY_HEADER]: answerKey, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  };
  console.log(`  ${method} ${path}`);

  // Unpaid first, only to show the terms. A 402 charges nothing.
  const probe = await fetch(`${API}${path}`, init);
  const terms = probe.headers.get("payment-required");
  if (probe.status === 402 && terms) {
    const a = decodePaymentRequiredHeader(terms).accepts[0]!;
    line("402 terms", `${Number(a.amount) / 1e6} USDC to ${a.payTo} on ${a.network}`);
    // The price list is public, so anything else is not a price to pay.
    if (a.network !== NETWORK || a.asset.toLowerCase() !== USDC[NETWORK].toLowerCase() || Number(a.amount) !== Math.round(ROUTES[name].priceUsd * 1e6)) {
      line("not paid", "these terms don't match the published price, token and network");
      return;
    }
  }

  let res: Response;
  try {
    res = await payFetch(`${API}${path}`, init);
  } catch (err) {
    line("no answer", `${err instanceof Error ? err.message : String(err)}; looking for a stored one`);
    await new Promise((r) => setTimeout(r, 5_000));
    res = await fetch(`${API}/v1/answer`, { headers: { accept: "application/json", [ANSWER_KEY_HEADER]: answerKey } });
  }
  // A proxy error page or an empty body should be reported, not crash the run.
  const json = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) {
    // A 402 after paying means the facilitator refused the payment; its reason rides in PAYMENT-REQUIRED.
    const again = res.status === 402 ? res.headers.get("payment-required") : null;
    const reason = again ? (decodePaymentRequiredHeader(again) as { error?: string }).error : undefined;
    const detail = reason ?? `${json.error?.code ?? ""}: ${json.error?.message ?? ""}`;
    line("failed", `${res.status} ${detail}${reason === "insufficient_funds" ? " (fund this payer with Base Sepolia USDC)" : ""}${json.error?.code === "PAYMENT_UNCONFIRMED" ? "" : " (no charge)"}`);
    return;
  }
  const settled = res.headers.get("payment-response");
  if (settled) {
    const s = decodePaymentResponseHeader(settled) as { transaction?: string; network?: string };
    line("settled", `${s.transaction ?? "?"} on ${s.network ?? "?"}`);
  }
  line(name, headlineOf(json));
  line("attestation", `${json.attestation?.requestId} ${dim(json.attestation?.responseHash ?? "")}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
