import { useState } from "react";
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
  | { k: "error"; message: string; charged: false };

type Props = {
  label: string; // e.g. "Run risk check · $0.03"
  path: string;
  method: "GET" | "POST";
  body?: unknown;
  disabled?: boolean;
  primary?: boolean;
  onResult: (json: Record<string, unknown>, receipt: Receipt | null) => void;
};

/** Every payment state from AGENT.md 7.5, each with its own message and a way forward. */
export function PayButton({ label, path, method, body, disabled, primary, onResult }: Props) {
  const wallet = useStore((s) => s.wallet);
  const setWallet = useStore((s) => s.setWallet);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });

  async function start() {
    try {
      const w = await loadWallet();
      let address = wallet.address;
      if (!address) {
        if (!w.hasInjectedWallet()) {
          setPhase({ k: "error", message: "Connect a wallet to pay per check. No browser wallet was found; Coinbase Wallet's extension works.", charged: false });
          return;
        }
        setPhase({ k: "working", note: "Waiting for your wallet…" });
        const c = await w.connect();
        setWallet({ address: c.address, chainId: c.chainId });
        address = c.address;
      }
      if ((await w.currentChainId()) !== w.chain.id) {
        setPhase({ k: "wrong-network" });
        return;
      }
      setPhase({ k: "working", note: "Reading the price…" });
      const t = await w.getTerms(path, method, body);
      if ("free" in t) {
        // Payments are off on this API (local development). Show the answer, say so.
        onResult(t.json as Record<string, unknown>, null);
        setPhase({ k: "idle" });
        return;
      }
      const bal = await w.usdcBalance(address, t.asset);
      if (bal < BigInt(t.amountAtomic)) {
        setPhase({ k: "short", terms: t });
        return;
      }
      setPhase({ k: "confirm", terms: t });
    } catch (err) {
      setPhase({ k: "error", message: err instanceof Error ? err.message : String(err), charged: false });
    }
  }

  async function pay(terms: Terms) {
    if (!wallet.address) return;
    setPhase({ k: "paying", terms });
    try {
      const w = await loadWallet();
      const { json, receipt } = await w.payAndCall(path, method, body, wallet.address);
      onResult(json, receipt);
      setPhase({ k: "idle" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPhase({ k: "error", message: msg, charged: false });
    }
  }

  async function switchNetwork() {
    try {
      const w = await loadWallet();
      await w.switchToTarget();
      setWallet({ chainId: w.chain.id });
      setPhase({ k: "idle" });
      void start();
    } catch (err) {
      setPhase({ k: "error", message: err instanceof Error ? err.message : String(err), charged: false });
    }
  }

  const busy = phase.k === "working" || phase.k === "paying";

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
            <button type="button" className="btn btn-primary" onClick={() => void pay(phase.terms)}>
              Sign and pay {money(phase.terms.amountUsd)}
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setPhase({ k: "idle" })}>
              Cancel
            </button>
          </div>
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
    </div>
  );
}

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
