import { canonicalResponseJson, responseHash, vigiliaLedgerAbi } from "@vigilia/shared";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { createPublicClient, http, type Hex } from "viem";
import { base, baseSepolia } from "viem/chains";
import { explorerFor } from "../components/AttestationStrip";
import { getAttestation, getAttestations, getRoot, LEDGER_ADDRESS, type AttestationDetail, type AttestationSummary } from "../lib/api";
import { shortAddr, utcAndLocal } from "../lib/format";

type Check =
  | { k: "idle" }
  | { k: "working"; step: string }
  | { k: "done"; local: Hex; api: Hex; chain: Hex | null; note: string | null; detail: AttestationDetail }
  | { k: "error"; message: string };

const clients = {
  8453: createPublicClient({ chain: base, transport: http() }),
  84532: createPublicClient({ chain: baseSepolia, transport: http() }),
} as const;

async function onchainHash(a: AttestationDetail, ledger: `0x${string}`): Promise<Hex | null> {
  const client = clients[a.chainId as keyof typeof clients];
  if (!client || a.blockNumber === undefined) return null;
  const logs = await client.getContractEvents({
    address: ledger,
    abi: vigiliaLedgerAbi,
    eventName: "Attested",
    args: { requestId: a.requestIdHash },
    fromBlock: BigInt(a.blockNumber),
    toBlock: BigInt(a.blockNumber),
  });
  const first = logs[0] as { args?: { responseHash?: Hex } } | undefined;
  return first?.args?.responseHash ?? null;
}

/** `/proof` Ledger: recompute the hash in this browser and compare it with the event on Base (AGENT.md 7.4, 8.4). */
export function Proof() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("id");
  const [list, setList] = useState<AttestationSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [ledger, setLedger] = useState<`0x${string}` | null>(LEDGER_ADDRESS);
  const [check, setCheck] = useState<Check>({ k: "idle" });
  const [showJson, setShowJson] = useState(false);
  const [pasted, setPasted] = useState("");
  const [mine, setMine] = useState<{ requestId: string; hash: Hex } | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);

  // The list refreshes every 30 s, so a pending answer turns confirmed without a reload.
  useEffect(() => {
    let stop = false;
    const load = () =>
      getAttestations(25)
        .then((r) => {
          if (stop) return;
          setList(r.attestations);
          setListError(null);
        })
        .catch((e: unknown) => !stop && setListError(e instanceof Error ? e.message : String(e)));
    void load();
    const id = setInterval(() => void load(), 30_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!LEDGER_ADDRESS) {
      getRoot()
        .then((r) => setLedger((r.ledger?.address as `0x${string}` | undefined) ?? null))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!selected) return;
    let stop = false;
    setShowJson(false);
    void (async () => {
      try {
        setCheck({ k: "working", step: "Fetching the stored answer…" });
        const detail = await getAttestation(selected);
        if (stop) return;
        setCheck({ k: "working", step: "Hashing it in this browser…" });
        const local = responseHash(detail.response);
        let chain: Hex | null = null;
        let note: string | null = null;
        if (detail.status !== "confirmed") note = "This answer has not been written to the ledger yet, so there is no onchain hash to compare.";
        else if (!ledger) note = "No ledger address is configured, so the onchain event can't be read.";
        else {
          setCheck({ k: "working", step: "Reading the event from Base…" });
          chain = await onchainHash(detail, ledger);
          if (!chain) note = "The event was not found in the block the API reported.";
        }
        if (!stop) setCheck({ k: "done", local, api: detail.responseHash, chain, note, detail });
      } catch (e) {
        if (!stop) setCheck({ k: "error", message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      stop = true;
    };
  }, [selected, ledger]);

  /** Hash the answer the visitor actually received, so the check does not rest on the API's stored copy. */
  function checkPasted() {
    setPasteError(null);
    try {
      const body = JSON.parse(pasted) as unknown;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("That is not a JSON object.");
      const requestId = (body as { requestId?: unknown }).requestId;
      if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error("The JSON has no requestId, so there is nothing to look up.");
      setMine({ requestId, hash: responseHash(body as Record<string, unknown>) });
      setParams({ id: requestId });
    } catch (e) {
      setMine(null);
      setPasteError(e instanceof SyntaxError ? "That is not valid JSON. Paste the whole response body." : e instanceof Error ? e.message : String(e));
    }
  }
  const myHash = mine && mine.requestId === selected ? mine.hash : null;

  return (
    <div className="page proof">
      <h1>Ledger</h1>
      <p className="lede">
        Every paid answer is hashed and the hash is written to a contract on Base. Pick one below: this page hashes the API's stored copy of the
        answer in your browser, reads the event from the chain, and tells you whether they agree. To check the answer you were actually sent,
        paste it in below; then the only thing taken from the API is where to look.
      </p>

      <div className="proof-grid">
        <section className="panel" aria-labelledby="recent">
          <h2 id="recent">Recent answers</h2>
          {listError ? <p role="alert">Couldn't load the ledger list: {listError}</p> : null}
          {list && list.length === 0 ? <p className="muted">No paid answers yet.</p> : null}
          {list === null && !listError ? <p className="muted">Loading…</p> : null}
          {list && list.length > 0 ? (
            <ul className="proof-list">
              {list.map((a) => (
                <li key={a.requestId}>
                  <button
                    type="button"
                    className={`proof-item${a.requestId === selected ? " is-active" : ""}`}
                    aria-pressed={a.requestId === selected}
                    onClick={() => setParams({ id: a.requestId })}
                  >
                    <span className="mono">{a.requestId.slice(0, 8)}</span>
                    <span>{a.route}</span>
                    <span>{a.ticker ?? shortAddr(a.token)}</span>
                    <span className="muted">{a.status}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="panel" aria-live="polite" aria-labelledby="check">
          <h2 id="check">Check</h2>
          {check.k === "idle" ? <p className="muted">Choose an answer on the left.</p> : null}
          {check.k === "working" ? <p>{check.step}</p> : null}
          {check.k === "error" ? <p role="alert">The check couldn't run: {check.message}</p> : null}
          {check.k === "done" ? (
            <>
              <Verdict c={check} mine={myHash} />
              <dl className="kvs">
                {myHash ? (
                  <div className="kv">
                    <dt>Hash of the answer you pasted</dt>
                    <dd className="mono hash">{myHash}</dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>Hash of the stored copy, computed here</dt>
                  <dd className="mono hash">{check.local}</dd>
                </div>
                <div className="kv">
                  <dt>Hash the API stored</dt>
                  <dd className="mono hash">{check.api}</dd>
                </div>
                <div className="kv">
                  <dt>Hash in the event on Base</dt>
                  <dd className="mono hash">{check.chain ?? "–"}</dd>
                </div>
                <div className="kv">
                  <dt>Answered</dt>
                  <dd>{utcAndLocal(check.detail.createdAt)}</dd>
                </div>
                {check.detail.txHash ? (
                  <div className="kv">
                    <dt>Transaction</dt>
                    <dd>
                      <a href={`${explorerFor(check.detail.chainId)}/tx/${check.detail.txHash}`} target="_blank" rel="noreferrer">
                        {shortAddr(check.detail.txHash)}, block {check.detail.blockNumber}
                      </a>
                    </dd>
                  </div>
                ) : null}
              </dl>
              {check.note ? <p className="muted">{check.note}</p> : null}
              <button type="button" className="btn btn-quiet" onClick={() => setShowJson((v) => !v)} aria-expanded={showJson}>
                {showJson ? "Hide" : "Show"} the exact bytes that were hashed
              </button>
              {showJson ? <pre className="json">{canonicalResponseJson(check.detail.response)}</pre> : null}
            </>
          ) : null}
        </section>
      </div>

      <section className="panel proof-paste" aria-labelledby="paste">
        <h2 id="paste">Check an answer you received</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            checkPasted();
          }}
        >
          <div className="field">
            <label htmlFor="pasted">Response JSON</label>
            <textarea id="pasted" className="mono" rows={6} value={pasted} onChange={(e) => setPasted(e.target.value)} spellCheck={false} />
            <span className="hint">The whole body of a paid response, as your client received it. It stays in this browser.</span>
            {pasteError ? (
              <span className="error" role="alert">
                {pasteError}
              </span>
            ) : null}
          </div>
          <button type="submit" className="btn" disabled={!pasted.trim()}>
            Hash it and compare
          </button>
        </form>
      </section>
    </div>
  );
}

function Verdict({ c, mine }: { c: Extract<Check, { k: "done" }>; mine: Hex | null }) {
  const sameAsApi = c.local === c.api;
  if (mine) {
    if (c.chain) {
      const ok = mine === c.chain;
      return <p className={`verdict ${ok ? "ok" : "bad"}`}>{ok ? "Your answer matches the ledger" : "Your answer does not match the ledger"}</p>;
    }
    const ok = mine === c.api;
    return (
      <p className={`verdict ${ok ? "wait" : "bad"}`}>
        {ok ? "Your answer matches the API's record. Waiting on the ledger." : "Your answer does not match the API's record"}
      </p>
    );
  }
  if (c.chain) {
    const ok = sameAsApi && c.chain === c.local;
    return <p className={`verdict ${ok ? "ok" : "bad"}`}>{ok ? "Hash matches the ledger" : "Mismatch"}</p>;
  }
  return (
    <p className={`verdict ${sameAsApi ? "wait" : "bad"}`}>
      {sameAsApi ? "Matches the API's record. Waiting on the ledger." : "Mismatch with the API's record"}
    </p>
  );
}
