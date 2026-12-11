import { useEffect, useState } from "react";
import { Link } from "react-router";
import { getAttestation, type AttestationSummary } from "../lib/api";
import { useStore } from "../state/store";

export const explorerFor = (chainId: number) => (chainId === 8453 ? "https://basescan.org" : "https://sepolia.basescan.org");

/** pending → confirmed · block N · view tx. Confirmation plays the mote-to-obelisk animation. */
export function AttestationStrip({ requestId }: { requestId: string }) {
  const [a, setA] = useState<AttestationSummary | null>(null);
  const pulse = useStore((s) => s.pulse);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async (n: number) => {
      try {
        const r = await getAttestation(requestId);
        if (stop) return;
        setA(r);
        if (r.status === "confirmed") {
          pulse(requestId);
          return;
        }
        if (r.status === "failed") return;
      } catch {
        /* not queued yet; keep polling */
      }
      if (!stop && n < 60) timer = setTimeout(() => void tick(n + 1), 5000);
    };
    void tick(0);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [requestId, pulse]);

  const status = a?.status ?? "pending";
  return (
    <div className="strip" aria-live="polite">
      <span>Attestation</span>
      {status === "pending" && <span className="muted">pending, written to the ledger in the next batch</span>}
      {status === "failed" && <span className="muted">could not be written after several tries</span>}
      {status === "confirmed" && a && (
        <span>
          confirmed in block <span className="mono">{a.blockNumber}</span>.{" "}
          {a.txHash ? (
            <a href={`${explorerFor(a.chainId)}/tx/${a.txHash}`} target="_blank" rel="noreferrer">
              View transaction
            </a>
          ) : null}
        </span>
      )}
      <Link to={`/proof?id=${requestId}`}>Check the hash</Link>
    </div>
  );
}
