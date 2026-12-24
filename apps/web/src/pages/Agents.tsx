import { ANSWER_KEY_HEADER, CAIP2, KNOWN_LEDGERS, PAYMENT_TIMEOUT_SECONDS, ROUTES, USDC } from "@vigilia/shared/constants";
import { useEffect, useState } from "react";
import { API_URL, CHAIN, getRoot, getStats, LEDGER_ADDRESS, type ApiRoot, type Stats } from "../lib/api";
import { money } from "../lib/format";

const chainName = CHAIN === "base" ? "Base" : "Base Sepolia";
const chainId = CHAIN === "base" ? CAIP2.base : CAIP2.baseSepolia;

const endpoints = [
  { ...ROUTES.quote, what: "Feed status, price, implied share price and gap risk for one token. ?token=0x…" },
  { ...ROUTES.risk, what: "Everything in quote, plus value, P&L and liquidation numbers for a position." },
  { ...ROUTES.advise, what: "Everything in risk, plus a short written read of the position by Claude." },
];

const snippet = `import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";

const account = privateKeyToAccount(process.env.AGENT_KEY as \`0x\${string}\`);
// ${chainName} only, and never more than the dearest check costs.
const client = new x402Client()
  .register("${chainId}", new ExactEvmScheme(account))
  .setSpendControls({ maxAmountPerPayment: "${ROUTES.advise.price}" });
const pay = wrapFetchWithPayment(fetch, client);

// Your own key for this answer, new for every call. If the connection drops after paying,
// GET ${API_URL}/v1/answer with the same header returns the answer.
const answerKey = randomBytes(32).toString("base64url");
const res = await pay("${API_URL}/v1/risk", {
  method: "POST",
  headers: { "content-type": "application/json", "${ANSWER_KEY_HEADER}": answerKey },
  body: JSON.stringify({ token: "0x…", amountTokens: "10", debtUsd: "2500", liquidationLtv: "0.8" }),
});
console.log(await res.json());
// A failed check returns a 4xx or 5xx and is not charged. The one exception is the error code
// PAYMENT_UNCONFIRMED: the payment may still go through, so ask /v1/answer before paying again.`;

const example402 = `POST /v1/risk HTTP/1.1
content-type: application/json

{"token":"0x…","amountTokens":"10"}

HTTP/1.1 402 Payment Required
PAYMENT-REQUIRED: <base64 JSON>

# decoded:
{
  "x402Version": 2,
  "accepts": [{
    "scheme": "exact",
    "network": "${chainId}",
    "amount": "30000",
    "asset": "${USDC[chainId]}",
    "payTo": "<Vigilia's address>",
    "maxTimeoutSeconds": ${PAYMENT_TIMEOUT_SECONDS}
  }]
}

# retry with PAYMENT-SIGNATURE: <signed EIP-3009 authorization>
# 200 OK carries PAYMENT-RESPONSE with the settlement reference.`;

/** `/agents` For agents (AGENT.md 7.4). Stats keep our own test wallets apart from real callers (N12). */
export function Agents() {
  const [root, setRoot] = useState<ApiRoot | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const [statsError, setStatsError] = useState(false);

  useEffect(() => {
    getRoot().then(setRoot).catch(() => {});
    getStats()
      .then(setStats)
      .catch(() => setStatsError(true));
  }, []);

  return (
    <div className="page agents">
      <h1>For agents</h1>
      <p className="lede">
        No keys and no sign-up. Call an endpoint, get a 402 with the price, pay it in USDC with x402, get the answer. If the check fails you get a 4xx
        or 5xx status and are not charged. One payment buys one check, and each wallet runs one check at a time.
      </p>

      <section className="panel">
        <h2>Endpoints</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Endpoint</th>
                <th scope="col">Price</th>
                <th scope="col">Returns</th>
              </tr>
            </thead>
            <tbody>
              {endpoints.map((e) => (
                <tr key={e.path}>
                  <td className="mono">
                    {e.method} {e.path}
                  </td>
                  <td className="mono">{e.price}</td>
                  <td>{e.what}</td>
                </tr>
              ))}
              <tr>
                <td className="mono">GET /v1/answer</td>
                <td className="mono">free</td>
                <td>An answer you paid for, again. Send its key in the {ANSWER_KEY_HEADER} header.</td>
              </tr>
              <tr>
                <td className="mono">GET /v1/stocks, /v1/attestations, /v1/stats</td>
                <td className="mono">free</td>
                <td>The watch list, the ledger index (hashes, never the answers) and call counts.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          Machine-readable: <a href={`${API_URL}/openapi.json`}>openapi.json</a> and <a href={`${API_URL}/llms.txt`}>llms.txt</a>.
        </p>
      </section>

      <section className="panel">
        <h2>What a 402 looks like</h2>
        <pre className="code">{example402}</pre>
      </section>

      <section className="panel">
        <div className="row spread">
          <h2>TypeScript</h2>
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              // The clipboard can be refused (permissions, an insecure origin); say so instead of failing quietly.
              const done = (r: "yes" | "failed") => {
                setCopied(r);
                setTimeout(() => setCopied(null), 2400);
              };
              if (!navigator.clipboard) return done("failed");
              navigator.clipboard.writeText(snippet).then(
                () => done("yes"),
                () => done("failed"),
              );
            }}
          >
            {copied === "yes" ? "Copied" : copied === "failed" ? "Copy failed, select the text" : "Copy"}
          </button>
        </div>
        <pre className="code">{snippet}</pre>
      </section>

      <section className="panel">
        <h2>Ledger and network</h2>
        <dl className="kvs">
          <div className="kv">
            <dt>Payments settle on</dt>
            <dd className="mono">{root?.network ?? "–"}</dd>
          </div>
          <div className="kv">
            <dt>Ledger contract</dt>
            <dd className="mono hash">{LEDGER_ADDRESS ?? KNOWN_LEDGERS[KNOWN_LEDGERS.length - 1]}</dd>
          </div>
        </dl>
      </section>

      <section className="panel">
        <h2>Usage</h2>
        {stats ? (
          <>
            <dl className="kvs">
              <div className="kv">
                <dt>Calls from other wallets</dt>
                <dd className="mono">
                  {stats.totals.external.calls} · {money(stats.totals.external.revenueUsd)}
                </dd>
              </div>
              <div className="kv">
                <dt>Calls from our own test wallets</dt>
                <dd className="mono">
                  {stats.totals.own.calls} · {money(stats.totals.own.revenueUsd)}
                </dd>
              </div>
            </dl>
            <p className="muted">Our own wallets are counted apart so the first number only counts real callers.</p>
          </>
        ) : statsError ? (
          <p className="muted">Usage numbers could not be loaded right now.</p>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </section>
    </div>
  );
}
