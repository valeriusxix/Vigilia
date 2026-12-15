import { useEffect, useState } from "react";
import { CHAIN } from "../lib/api";
import { shortAddr } from "../lib/format";
import { useStore } from "../state/store";

const targetId = CHAIN === "base" ? 8453 : 84532;
const targetName = CHAIN === "base" ? "Base" : "Base Sepolia";

/** Connect / address / network badge (AGENT.md 7.4). The wallet code loads only when it is used. */
export function WalletButton() {
  const wallet = useStore((s) => s.wallet);
  const setWallet = useStore((s) => s.setWallet);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!wallet.address) return;
    // The wallet module loads asynchronously: if this effect is cleaned up first, the listeners
    // must not be attached afterwards, or every address change would stack another pair.
    let cancelled = false;
    let off = () => {};
    void import("../lib/wallet").then((w) => {
      if (cancelled) return;
      off = w.onWalletEvents({
        accounts: (a) => setWallet({ address: (a[0] as `0x${string}` | undefined) ?? null }),
        chain: (id) => setWallet({ chainId: id }),
      });
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [wallet.address, setWallet]);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const w = await import("../lib/wallet");
      const c = await w.connect();
      setWallet({ address: c.address, chainId: c.chainId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function switchNetwork() {
    try {
      const w = await import("../lib/wallet");
      await w.switchToTarget();
      setWallet({ chainId: w.chain.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!wallet.address) {
    return (
      <div className="wallet">
        <button type="button" className="btn" onClick={() => void connect()} disabled={busy}>
          {busy ? "Waiting for wallet…" : "Connect wallet"}
        </button>
        {error ? <p className="wallet-error" role="alert">{error}</p> : null}
      </div>
    );
  }

  const right = wallet.chainId === targetId;
  return (
    <div className="wallet">
      <span className="wallet-addr mono" title={wallet.address}>{shortAddr(wallet.address)}</span>
      {right ? (
        <span className="badge">{targetName}</span>
      ) : (
        <button type="button" className="btn btn-quiet" onClick={() => void switchNetwork()}>
          Switch to {targetName}
        </button>
      )}
      {error ? <p className="wallet-error" role="alert">{error}</p> : null}
    </div>
  );
}
