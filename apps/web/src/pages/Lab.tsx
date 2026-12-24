import { positionInputSchema, type AdviseResponse, type RiskResponse } from "@vigilia/shared";
import { useMemo, useState } from "react";
import { AttestationStrip } from "../components/AttestationStrip";
import { PayButton, ReceiptLine } from "../components/PayButton";
import { ResultCard } from "../components/ResultCard";
import type { Receipt } from "../lib/wallet";
import { useStore } from "../state/store";

type Form = { token: string; amountTokens: string; entryPrice: string; debtUsd: string; liquidationLtv: string; borrowAprPct: string };

function bodyOf(f: Form) {
  const out: Record<string, string> = { token: f.token, amountTokens: f.amountTokens.trim() };
  if (f.entryPrice.trim()) out.entryPrice = f.entryPrice.trim();
  if (f.debtUsd.trim()) out.debtUsd = f.debtUsd.trim();
  if (f.liquidationLtv.trim()) out.liquidationLtv = f.liquidationLtv.trim();
  if (f.borrowAprPct.trim()) out.borrowAprPct = f.borrowAprPct.trim();
  return out;
}

/** `/lab` Risk Lab (AGENT.md 7.4). The form is checked with the API's own schema before anyone pays. */
export function Lab() {
  const stocks = useStore((s) => s.stocks).filter((s) => s.feed);
  const [form, setForm] = useState<Form>({ token: "", amountTokens: "", entryPrice: "", debtUsd: "", liquidationLtv: "", borrowAprPct: "" });
  const [result, setResult] = useState<RiskResponse | AdviseResponse | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [touched, setTouched] = useState(false);
  // Only one of the two pay buttons holds an open confirm or error panel at a time.
  const [activeButton, setActiveButton] = useState<"risk" | "advise" | null>(null);
  const [announce, setAnnounce] = useState("");
  const keepAnswer = useStore((s) => s.keepAnswer);

  const token = form.token || stocks[0]?.address || "";
  const body = useMemo(() => bodyOf({ ...form, token }), [form, token]);
  const parsed = positionInputSchema.safeParse(body);
  const errors: Record<string, string> = {};
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      const k = String(i.path[0] ?? "form");
      errors[k] ??= i.message;
    }
  }
  const show = (k: string) => (touched && errors[k] ? <span className="error">{errors[k]}</span> : null);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => {
    setTouched(true);
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  const onResult = (json: Record<string, unknown>, r: Receipt | null) => {
    const res = json as unknown as RiskResponse | AdviseResponse;
    setResult(res);
    setReceipt(r);
    keepAnswer(json);
    // A short line for screen readers; the card itself is read when someone moves to it.
    setAnnounce(`${"advisory" in res ? "Risk and advisory" : "Risk check"} for ${res.token.ticker} is ready below.`);
  };

  return (
    <div className="page lab">
      <h1>Risk Lab</h1>
      <p className="lede">
        Put in a position and see what the weekend could do to it: value, liquidation price, and the chance the price crosses it before the market
        reopens.
      </p>

      <form className="panel lab-form" onSubmit={(e) => e.preventDefault()} noValidate>
        <div className="field">
          <label htmlFor="token">Stock</label>
          <select id="token" value={token} onChange={set("token")}>
            {stocks.length === 0 ? <option value="">Loading…</option> : null}
            {stocks.map((s) => (
              <option key={s.address} value={s.address}>
                {s.ticker} · {s.name}
              </option>
            ))}
          </select>
          {show("token")}
        </div>
        <div className="field">
          <label htmlFor="amount">Tokens held</label>
          <input id="amount" inputMode="decimal" placeholder="12.5" value={form.amountTokens} onChange={set("amountTokens")} />
          {show("amountTokens")}
        </div>
        <div className="field">
          <label htmlFor="entry">Entry price, optional</label>
          <input id="entry" inputMode="decimal" placeholder="USD per token" value={form.entryPrice} onChange={set("entryPrice")} />
          {show("entryPrice")}
        </div>
        <fieldset className="lab-debt">
          <legend>If you borrowed against it</legend>
          <div className="field">
            <label htmlFor="debt">Debt in USD</label>
            <input id="debt" inputMode="decimal" value={form.debtUsd} onChange={set("debtUsd")} />
            {show("debtUsd")}
          </div>
          <div className="field">
            <label htmlFor="ltv">Liquidation LTV</label>
            <input id="ltv" inputMode="decimal" placeholder="0.8" value={form.liquidationLtv} onChange={set("liquidationLtv")} />
            <span className="hint">The loan-to-value at which the lender liquidates, between 0 and 1.</span>
            {show("liquidationLtv")}
          </div>
          <div className="field">
            <label htmlFor="apr">Borrow APR %</label>
            <input id="apr" inputMode="decimal" value={form.borrowAprPct} onChange={set("borrowAprPct")} />
            {show("borrowAprPct")}
          </div>
        </fieldset>

        <div className="row">
          <PayButton
            primary
            label="Run risk check · $0.03"
            path="/v1/risk"
            method="POST"
            body={body}
            disabled={!parsed.success}
            active={activeButton === "risk"}
            onActivate={() => setActiveButton("risk")}
            onResult={onResult}
          />
          <PayButton
            label="Risk + advisory · $0.10"
            path="/v1/advise"
            method="POST"
            body={body}
            disabled={!parsed.success}
            active={activeButton === "advise"}
            onActivate={() => setActiveButton("advise")}
            onResult={onResult}
          />
        </div>
        <p className="fine">
          What happens to your numbers: Vigilia stores the answer, with your position in it, so you can open it again. Besides us, only someone with the
          answer's key can read it, and the key comes with the answer. The public ledger gets a hash, the stock and the type of check. For the advisory, the
          risk figures (not your wallet address) are sent to Claude, directly or through a gateway.
        </p>
      </form>

      <p className="visually-hidden" role="status">
        {announce}
      </p>
      {result ? (
        <section className="lab-result" aria-label="Result">
          <ResultCard r={result} />
          {receipt ? <ReceiptLine r={receipt} /> : null}
          {result.attestation ? <AttestationStrip requestId={result.requestId} /> : null}
        </section>
      ) : null}
    </div>
  );
}
