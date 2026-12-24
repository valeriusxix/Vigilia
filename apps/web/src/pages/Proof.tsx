import { canonicalResponseJson, responseHash } from "@vigilia/shared";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { type Hex } from "viem";
import { explorerFor } from "../components/AttestationStrip";
import { getAnswer, getAttestation, getAttestations, type AttestationDetail, type AttestationSummary } from "../lib/api";
import { shortAddr, utcAndLocal } from "../lib/format";
import { checkCopy, checkDetail, idHashOf, judge, LEDGER_CHAIN_ID, readLedger, type OnchainRecord } from "../lib/proof";
import { useStore } from "../state/store";

type Copy = { from: "yours" | "stored"; answer: Record<string, unknown>; hash: Hex };
type Check =
  | { k: "idle" }
  | { k: "working"; step: string }
  | { k: "done"; idHash: Hex; copy: Copy | null; detail: AttestationDetail; chain: OnchainRecord | null; note: string | null }
  | { k: "error"; message: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `/proof` Ledger: recompute the hash in this browser and compare it with the event on Base (AGENT.md 7.4, 8.4). */
export function Proof() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("id");
  const answers = useStore((s) => s.answers);
  const keepAnswer = useStore((s) => s.keepAnswer);
  const [list, setList] = useState<AttestationSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>({ k: "idle" });
  const [showJson, setShowJson] = useState(false);
  const [pasted, setPasted] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);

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
        .catch((e: unknown) => !stop && setListError(message(e)));
    void load();
    const id = setInterval(() => void load(), 30_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, []);

  // The copy this visitor holds, whether the record was picked by its request id or by the id's hash.
  const mine = useMemo(() => {
    const idHash = selected ? idHashOf(selected) : null;
    return idHash ? Object.entries(answers).find(([id]) => idHashOf(id) === idHash)?.[1] : undefined;
  }, [selected, answers]);
  useEffect(() => {
    if (!selected) return;
    let stop = false;
    setShowJson(false);
    void (async () => {
      try {
        const idHash = idHashOf(selected);
        if (!idHash) throw new Error("That is not a request id.");
        setCheck({ k: "working", step: "Fetching the record…" });
        const detail = await getAttestation(selected);
        if (stop) return;
        checkDetail(detail, idHash);
        setCheck({ k: "working", step: "Hashing it in this browser…" });
        let copy: Copy | null = null;
        if (mine) {
          checkCopy(mine, idHash);
          copy = { from: "yours", answer: mine, hash: responseHash(mine) };
        } else if (detail.response) copy = { from: "stored", answer: detail.response, hash: responseHash(detail.response) };

        let chain: OnchainRecord | null = null;
        let note: string | null = null;
        if (detail.status !== "confirmed") note = "This answer has not been written to the ledger yet, so there is no onchain hash to compare.";
        else {
          setCheck({ k: "working", step: "Reading the event from Base…" });
          chain = await readLedger(idHash, detail.blockNumber);
          if (!chain.attestedAt) note = "The ledger holds no record with this id, although the API says it does.";
          else if (!copy)
            note = "The answer itself is private: only whoever paid for it can open it. This check shows that the hash the API lists is the one on Base. To check an answer you received, use the form below.";
        }
        if (!stop) setCheck({ k: "done", idHash, copy, detail, chain, note });
      } catch (e) {
        if (!stop) setCheck({ k: "error", message: message(e) });
      }
    })();
    return () => {
      stop = true;
    };
  }, [selected, mine]);

  /** Take an answer the visitor holds and check that copy, so the check does not rest on the API's stored one. */
  function take(body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("That is not a JSON object.");
    const requestId = (body as { requestId?: unknown }).requestId;
    if (typeof requestId !== "string" || requestId.startsWith("0x") || !idHashOf(requestId)) throw new Error("The JSON has no requestId, so there is nothing to look up.");
    keepAnswer(body as Record<string, unknown>);
    setParams({ id: requestId });
  }

  function checkPasted() {
    setPasteError(null);
    try {
      take(JSON.parse(pasted));
    } catch (e) {
      setPasteError(e instanceof SyntaxError ? "That is not valid JSON. Paste the whole response body." : message(e));
    }
  }

  async function fetchByKey() {
    setKeyError(null);
    try {
      const answer = await getAnswer(key.trim());
      setPasted(JSON.stringify(answer, null, 2));
      take(answer);
    } catch (e) {
      setKeyError(message(e));
    }
  }

  return (
    <div className="page proof">
      <h1>Ledger</h1>
      <p className="lede">
        Every paid answer is hashed and the hash is written to a contract on Base. Pick a record and this page reads the event from the chain itself
        and tells you whether it holds the hash the API lists. Answers stay private to whoever paid for them. If you have one, check it below: it is
        hashed in your browser and compared with the ledger, and the API is only asked which block to look in.
      </p>

      <div className="proof-grid">
        <section className="panel" aria-labelledby="recent">
          <h2 id="recent">Recent answers</h2>
          {listError ? <p role="alert">Couldn't load the ledger list: {listError}</p> : null}
          {list && list.length === 0 ? <p className="muted">No paid answers yet.</p> : null}
          {list === null && !listError ? <p className="muted">Loading…</p> : null}
          {list && list.length > 0 ? (
            <ul className="proof-list">
              {list.map((a) => {
                const active = selected !== null && idHashOf(selected) === a.requestIdHash;
                return (
                  <li key={a.requestIdHash}>
                    <button type="button" className={`proof-item${active ? " is-active" : ""}`} aria-pressed={active} onClick={() => setParams({ id: a.requestIdHash })}>
                      <span className="mono">{a.requestIdHash.slice(0, 10)}</span>
                      <span>{a.route}</span>
                      <span>{a.ticker ?? shortAddr(a.token)}</span>
                      <span className="muted">{a.status}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <section className="panel" aria-live="polite" aria-labelledby="check">
          <h2 id="check">Check</h2>
          {check.k === "idle" ? <p className="muted">Choose a record on the left.</p> : null}
          {check.k === "working" ? <p>{check.step}</p> : null}
          {check.k === "error" ? <p role="alert">The check couldn't run: {check.message}</p> : null}
          {check.k === "done" ? (
            <>
              <Verdict c={check} />
              <dl className="kvs">
                {check.copy ? (
                  <div className="kv">
                    <dt>{check.copy.from === "yours" ? "Hash of your answer, computed here" : "Hash of the stored copy, computed here"}</dt>
                    <dd className="mono hash">{check.copy.hash}</dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>Hash the API lists</dt>
                  <dd className="mono hash">{check.detail.responseHash}</dd>
                </div>
                <div className="kv">
                  <dt>Hash in the event on Base</dt>
                  <dd className="mono hash">{check.chain?.responseHash ?? "–"}</dd>
                </div>
                <div className="kv">
                  <dt>Written to the ledger</dt>
                  <dd>{check.chain?.attestedAt ? utcAndLocal(check.chain.attestedAt.toISOString()) : "–"}</dd>
                </div>
                {check.chain?.ledger ? (
                  <div className="kv">
                    <dt>Ledger contract</dt>
                    <dd>
                      <a href={`${explorerFor(LEDGER_CHAIN_ID)}/address/${check.chain.ledger}`} target="_blank" rel="noreferrer">
                        {shortAddr(check.chain.ledger)}
                      </a>
                    </dd>
                  </div>
                ) : null}
                {check.detail.txHash ? (
                  <div className="kv">
                    <dt>Transaction</dt>
                    <dd>
                      <a href={`${explorerFor(LEDGER_CHAIN_ID)}/tx/${check.detail.txHash}`} target="_blank" rel="noreferrer">
                        {shortAddr(check.detail.txHash)}, block {check.detail.blockNumber}
                      </a>
                    </dd>
                  </div>
                ) : null}
              </dl>
              {check.note ? <p className="muted">{check.note}</p> : null}
              {check.copy ? (
                <>
                  <button type="button" className="btn btn-quiet" onClick={() => setShowJson((v) => !v)} aria-expanded={showJson}>
                    {showJson ? "Hide" : "Show"} the exact bytes that were hashed
                  </button>
                  {showJson ? <pre className="json">{canonicalResponseJson(check.copy.answer)}</pre> : null}
                </>
              ) : null}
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
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchByKey();
          }}
        >
          <div className="field">
            <label htmlFor="answer-key">Or your answer key</label>
            <input id="answer-key" className="mono" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} />
            <span className="hint">It came with the answer, as attestation.answerKey. It fetches the stored answer and checks it.</span>
            {keyError ? (
              <span className="error" role="alert">
                {keyError}
              </span>
            ) : null}
          </div>
          <button type="submit" className="btn" disabled={!key.trim()}>
            Fetch and check
          </button>
        </form>
      </section>
    </div>
  );
}

function Verdict({ c }: { c: Extract<Check, { k: "done" }> }) {
  const v = judge({ copy: c.copy?.hash ?? null, from: c.copy?.from ?? null, api: c.detail.responseHash, chain: c.chain });
  return <p className={`verdict ${v.tone}`}>{v.text}</p>;
}
