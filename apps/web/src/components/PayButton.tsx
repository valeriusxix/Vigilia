import { useEffect, useRef, useState } from "react";
import { CHAIN } from "../lib/api";
import { money, shortAddr } from "../lib/format";
import type { Receipt, Terms } from "../lib/wallet";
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
  | { k: "error"; message: string; charged: "no" | "maybe" };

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
const settled = (p: Phase) => p.k !== "working" && p.k !== "paying";

/** Every payment state from AGENT.md 7.5, each with its own message and a way forward. */
export function PayButton({ label, path, method, body, disabled, primary, active, onActivate, onResult }: Props) {
  const wallet = useStore((s) => s.wallet);
  const setWallet = useStore((s) => s.setWallet);
  const [phase, setPhase] = useState<Phase>(idle);
  // Each run gets a number; a run whose request has since changed or been cancelled drops its result.
  const run = useRef(0);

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
          set({ k: "error", message: "Connect a wallet to pay per check. No browser wallet was found; Coinbase Wallet's extension works.", charged: "no" });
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
      set({ k: "error", message: w.isUserRejection(err) ? "You declined in your wallet." : errorText(err), charged: "no" });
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
      const charged = err instanceof w.MaybeChargedError ? "maybe" : "no";
      const message = w.isUserRejection(err) ? "You declined the signature in your wallet." : errorText(err);
      if (run.current === me) setPhase({ k: "error", message, charged });
    }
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
      setPhase({ k: "error", message: w.isUserRejection(err) ? "The network switch was declined in your wallet." : errorText(err), charged: "no" });
    }
  }

  const busy = !settled(phase);

  return (
    <div className="pay">
      <button type="button" className={`btn${primary ? " btn-primary" : ""}`} disabled={disabled || busy} onClick={() => void start()} aria-busy={busy}>
        {phase.k === "paying" ? "Paying…" : phase.k === "working" ? "One moment…" : label}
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
            Pay <span className="mono">{money(phase.terms.amountUsd)}</span> USDC to <span className="mono">{shortAddr(phase.terms.payTo)}</span> on {chainName}. Your wallet asks you to sign once; if the check fails, nothing is charged.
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
          {phase.message}
          {phase.charged === "no" ? " No charge was made." : null}{" "}
          <button type="button" className="btn btn-quiet" onClick={() => void start()}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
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
