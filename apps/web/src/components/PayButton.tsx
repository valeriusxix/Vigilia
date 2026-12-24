import { useEffect, useRef, useState } from "react";
import { CHAIN } from "../lib/api";
import { money, shortAddr } from "../lib/format";
import type { Fate, Receipt, Terms, Unresolved } from "../lib/wallet";
import { useStore } from "../state/store";

const loadWallet = () => import("../lib/wallet");
const chainName = CHAIN === "base" ? "Base" : "Base Sepolia";

type Phase =
  | { k: "idle" }
  | { k: "working"; note: string }
  | { k: "wrong-network" }
  | { k: "short"; terms: Terms }
  | { k: "confirm"; terms: Terms }
  | { k: "paying"; terms: Terms }
  /** Signed, but no clean answer came back: finding out whether the money moved. */
  | { k: "resolving"; payment: Unresolved; fate: Fate | null }
  | { k: "unresolved"; payment: Unresolved; fate: Fate }
  | { k: "error"; message: string };

type Props = {
  label: string; // e.g. "Run risk check · $0.03"
  path: string;
  method: "GET" | "POST";
  body?: unknown;
  disabled?: boolean;
  primary?: boolean;
  /**
   * When several buttons share a page, only the active one keeps its confirm or error panel open.
   * Leave both out for a button that stands alone.
   */
  active?: boolean;
  onActivate?: () => void;
  onResult: (json: Record<string, unknown>, receipt: Receipt | null) => void;
};

const idle: Phase = { k: "idle" };
/** Phases a change of inputs may close. A signed payment stays on screen until its fate is known. */
const settled = (p: Phase) => !["working", "paying", "resolving", "unresolved"].includes(p.k);

/** A signature is good for two minutes and the API re-checks every minute, so five minutes sees it through. */
const RESOLVE_EVERY_MS = 15_000;
const RESOLVE_TRIES = 20;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every payment state from AGENT.md 7.5, each with its own message and a way forward. */
export function PayButton({ label, path, method, body, disabled, primary, active, onActivate, onResult }: Props) {
  const wallet = useStore((s) => s.wallet);
  const setWallet = useStore((s) => s.setWallet);
  const [phase, setPhase] = useState<Phase>(idle);
  // Each run gets a number; a run whose request has since changed or been cancelled drops its result.
  const run = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  // A different request (new inputs, another stock) or another button taking over closes any
  // terms, warning or error that belonged to the old one. A payment already under way finishes.
  const requestKey = `${method} ${path} ${JSON.stringify(body ?? null)}`;
  useEffect(() => {
    setPhase((p) => {
      if (!settled(p)) return p;
      run.current++;
      return idle;
    });
  }, [requestKey]);
  useEffect(() => {
    if (active === false) {
      setPhase((p) => {
        if (!settled(p)) return p;
        run.current++;
        return idle;
      });
    }
  }, [active]);

  async function start() {
    onActivate?.();
    const me = ++run.current;
    const set = (p: Phase) => {
      if (run.current === me) setPhase(p);
    };
    try {
      const w = await loadWallet();
      let address = wallet.address;
      if (!address) {
        if (!w.hasInjectedWallet()) {
          set({ k: "error", message: "Connect a wallet to pay per check. No browser wallet was found; Coinbase Wallet's extension works." });
          return;
        }
        set({ k: "working", note: "Waiting for your wallet…" });
        const c = await w.connect();
        setWallet({ address: c.address, chainId: c.chainId });
        address = c.address;
      }
      if ((await w.currentChainId()) !== w.chain.id) {
        set({ k: "wrong-network" });
        return;
      }
      set({ k: "working", note: "Reading the price…" });
      const t = await w.getTerms(path, method, body);
      if (run.current !== me) return;
      if ("free" in t) {
        // Payments are off on this API (local development). Show the answer, say so.
        onResult(t.json as Record<string, unknown>, null);
        set(idle);
        return;
      }
      const bal = await w.usdcBalance(address, t.asset);
      if (bal < BigInt(t.amountAtomic)) {
        set({ k: "short", terms: t });
        return;
      }
      set({ k: "confirm", terms: t });
    } catch (err) {
      const w = await loadWallet();
      set({ k: "error", message: w.isUserRejection(err) ? "You declined in your wallet." : errorText(err) });
    }
  }

  async function pay(terms: Terms) {
    if (!wallet.address || disabled) return;
    const me = ++run.current;
    setPhase({ k: "paying", terms });
    const w = await loadWallet();
    try {
      const { json, receipt } = await w.payAndCall(path, method, body, wallet.address, terms);
      // A paid answer is always shown, even if the inputs changed meanwhile: it was paid for.
      onResult(json, receipt);
      if (run.current === me) setPhase(idle);
    } catch (err) {
      if (err instanceof w.UnresolvedPaymentError) return void resolve(err.payment, me);
      // Nothing was signed, so nothing can be charged.
      const message = w.isUserRejection(err) ? "You declined the signature in your wallet." : errorText(err);
      if (run.current === me) setPhase({ k: "error", message });
    }
  }

  /**
   * After a signature, an error alone does not say whether the money moved. Ask the API for the stored
   * answer and USDC for the signature's state, and keep asking until one of them settles it.
   */
  async function resolve(payment: Unresolved, me = ++run.current) {
    const w = await loadWallet();
    let fate: Fate = { k: "unknown" };
    for (let i = 0; i < RESOLVE_TRIES && mounted.current; i++) {
      if (run.current === me) setPhase({ k: "resolving", payment, fate: i === 0 ? null : fate });
      fate = await w.resolvePayment(payment);
      if (fate.k === "answered") {
        onResult(fate.paid.json, fate.paid.receipt);
        if (run.current === me) setPhase(idle);
        return;
      }
      // Settled one way or the other: expired unused, or refused by the API and unused onchain.
      if (free(fate, payment)) break;
      await pause(RESOLVE_EVERY_MS);
    }
    if (run.current === me) setPhase({ k: "unresolved", payment, fate });
  }

  async function switchNetwork() {
    try {
      const w = await loadWallet();
      await w.switchToTarget();
      setWallet({ chainId: w.chain.id });
      setPhase(idle);
      void start();
    } catch (err) {
      const w = await loadWallet();
      setPhase({ k: "error", message: w.isUserRejection(err) ? "The network switch was declined in your wallet." : errorText(err) });
    }
  }

  // While a signed payment may still go through, a second one could pay twice.
  const busy = !settled(phase) && !(phase.k === "unresolved" && free(phase.fate, phase.payment));

  return (
    <div className="pay">
      <button type="button" className={`btn${primary ? " btn-primary" : ""}`} disabled={disabled || busy} onClick={() => void start()} aria-busy={busy}>
        {phase.k === "paying" ? "Paying…" : phase.k === "resolving" ? "Checking your payment…" : phase.k === "working" ? "One moment…" : label}
      </button>

      {phase.k === "working" && <p className="pay-note">{phase.note}</p>}

      {phase.k === "wrong-network" && (
        <div className="pay-note" role="alert">
          Your wallet is on another network. Checks are paid on {chainName}.{" "}
          <button type="button" className="btn btn-quiet" onClick={() => void switchNetwork()}>
            Switch to {chainName}
          </button>
        </div>
      )}

      {phase.k === "short" && (
        <div className="pay-note" role="alert">
          This check costs <span className="mono">{money(phase.terms.amountUsd)}</span> in USDC on {chainName}, and this wallet holds less than that.
          {CHAIN !== "base" ? " Circle's testnet faucet gives out test USDC." : null}
        </div>
      )}

      {phase.k === "confirm" && (
        <div className="pay-confirm" role="group" aria-label="Confirm payment">
          <p>
            Pay <span className="mono">{money(phase.terms.amountUsd)}</span> USDC to <span className="mono hash">{phase.terms.payTo}</span> on {chainName}. Your wallet asks you to sign once. The payment is only collected when your answer is ready.
          </p>
          <div className="row">
            <button type="button" className="btn btn-primary" disabled={disabled} onClick={() => void pay(phase.terms)}>
              Sign and pay {money(phase.terms.amountUsd)}
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                run.current++;
                setPhase(idle);
              }}
            >
              Cancel
            </button>
          </div>
          {disabled ? <p className="hint">Fix the form above before paying.</p> : null}
        </div>
      )}

      {phase.k === "error" && (
        <div className="pay-note pay-error" role="alert">
          {phase.message} No charge was made.{" "}
          <button type="button" className="btn btn-quiet" onClick={() => void start()}>
            Try again
          </button>
        </div>
      )}

      {(phase.k === "resolving" || phase.k === "unresolved") && (
        <PaymentFate
          payment={phase.payment}
          fate={phase.fate}
          done={phase.k === "unresolved"}
          onCheck={() => void resolve(phase.payment)}
          onRetry={() => void start()}
        />
      )}
    </div>
  );
}

/** True once it is known that nothing was charged. */
const free = (fate: Fate | null, payment: Unresolved) => fate?.k === "not-charged" || (fate?.k === "open" && payment.apiSaysUncharged);

/** What is known about a signed payment, and the one safe thing to do next. */
function PaymentFate({ payment, fate, done, onCheck, onRetry }: { payment: Unresolved; fate: Fate | null; done: boolean; onCheck: () => void; onRetry: () => void }) {
  const uncharged = free(fate, payment);
  return (
    <div className={`pay-note${done && !uncharged ? " pay-error" : ""}`} role={done ? "alert" : "status"}>
      <p>
        {payment.reason} {fateText(fate, payment)}
      </p>
      {done && uncharged ? (
        <button type="button" className="btn btn-quiet" onClick={onRetry}>
          Try again
        </button>
      ) : null}
      {done && !uncharged ? (
        <button type="button" className="btn btn-quiet" onClick={onCheck}>
          Check again
        </button>
      ) : null}
      {fate && !uncharged ? (
        <p className="fine">
          Your answer key: <span className="mono hash">{payment.answerKey}</span>. Keep it. With it you can fetch the answer on the Ledger page once the payment is confirmed.
        </p>
      ) : null}
    </div>
  );
}

function fateText(fate: Fate | null, payment: Unresolved): string {
  if (!fate) return "Checking whether the payment went through…";
  switch (fate.k) {
    case "not-charged":
      return "The payment expired unused, so no charge was made.";
    case "charged":
      return "The payment went through. The answer isn't ready to fetch yet; don't pay again.";
    case "open": {
      const until = fate.until.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return payment.apiSaysUncharged
        ? `USDC shows no charge, and this signature can't be used after ${until}.`
        : `USDC shows no charge so far, but the payment can still go through until ${until}. Don't pay again before then.`;
    }
    default:
      return "Whether you were charged couldn't be checked just now. Look at your wallet's USDC history before you pay again.";
  }
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function ReceiptLine({ r }: { r: Receipt }) {
  return (
    <p className="receipt">
      Paid <span className="mono">{money(r.amountUsd)}</span> from <span className="mono">{shortAddr(r.payer)}</span> on <span className="mono">{r.network}</span>
      {r.transaction ? (
        <>
          , settlement <span className="mono">{shortAddr(r.transaction)}</span>
        </>
      ) : null}
      .
    </p>
  );
}
