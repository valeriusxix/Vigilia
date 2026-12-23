import { useEffect, useState } from "react";
import { Link } from "react-router";
import { getAttestation, type AttestationDetail } from "../lib/api";
import { useStore } from "../state/store";

export const explorerFor = (chainId: number) => (chainId === 8453 ? "https://basescan.org" : "https://sepolia.basescan.org");

/** Poll every 5 s for the first minute, then back off to once a minute; stop after about an hour. */
const delayFor = (n: number) => (n < 12 ? 5_000 : Math.min(60_000, 5_000 * 2 ** Math.min(4, n - 11)));
const MAX_POLLS = 80;

/** pending → confirmed · block N · view tx. */
export function AttestationStrip({ requestId }: { requestId: string }) {
  const [a, setA] = useState<AttestationDetail | null>(null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    setA(null);
    setGaveUp(false);
    const tick = async (n: number) => {
      try {
        const r = await getAttestation(requestId);
        if (stop) return;
        setA(r);
        // Confirmed is final. With no ledger writer nothing will change, so stop asking.
        if (r.status === "confirmed" || r.ledgerWriter === "off") return;
      } catch {
        /* not queued yet; keep polling */
      }
      if (stop) return;
      if (n >= MAX_POLLS) {
        setGaveUp(true);
        return;
      }
      timer = setTimeout(() => void tick(n + 1), delayFor(n));
    };
    void tick(0);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [requestId]);

  const status = a?.status ?? "pending";
  const off = a?.ledgerWriter === "off";
  return (
    <div className="strip" aria-live="polite">
      <span>Attestation</span>
      {status === "pending" && off && <span className="muted">recorded, but this server is not writing to the ledger right now</span>}
      {status === "pending" && !off && (
        <span className="muted">{gaveUp ? "still pending; check the Ledger page later" : "pending, written to the ledger in the next batch"}</span>
      )}
      {status === "failed" && <span className="muted">not written yet after several tries; the server keeps retrying every hour</span>}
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
      <SaveAnswer requestId={requestId} />
    </div>
  );
}

/** The answer is private and opens with its key, which is inside this file: without it nobody can show it again. */
function SaveAnswer({ requestId }: { requestId: string }) {
  const answer = useStore((s) => s.answers[requestId]);
  if (!answer) return null;
  const save = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(answer, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `vigilia-${requestId.slice(0, 8)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };
  return (
    <button type="button" className="btn btn-quiet" onClick={save} title="Includes the key that opens this answer again">
      Save this answer
    </button>
  );
}
