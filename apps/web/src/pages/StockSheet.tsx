import type { QuoteResponse } from "@vigilia/shared";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { AttestationStrip } from "../components/AttestationStrip";
import { PayButton, ReceiptLine } from "../components/PayButton";
import { ResultCard } from "../components/ResultCard";
import { Sheet } from "../components/Sheet";
import { StatusChip, statusOf } from "../components/StatusChip";
import { money, utcAndLocal } from "../lib/format";
import type { Receipt } from "../lib/wallet";
import { useStore } from "../state/store";

/**
 * `/stock/:address`: free data first, then the paid quote (AGENT.md 7.4). Keyed by address, so
 * moving to another stock starts clean: no quote, receipt or half-finished payment carries over.
 */
export function StockSheet() {
  const { address = "" } = useParams();
  return <StockSheetFor key={address.toLowerCase()} address={address} />;
}

function StockSheetFor({ address }: { address: string }) {
  const navigate = useNavigate();
  const stocks = useStore((s) => s.stocks);
  const select = useStore((s) => s.select);
  const stock = stocks.find((s) => s.address.toLowerCase() === address.toLowerCase());
  const keepAnswer = useStore((s) => s.keepAnswer);
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  useEffect(() => {
    select(stock?.address ?? null);
    return () => select(null);
  }, [stock?.address, select]);

  const close = () => void navigate("/");

  if (!stock) {
    return (
      <Sheet title="Stock" onClose={close}>
        <p>{stocks.length ? "This token is not on the watch list." : "Loading the stock list…"}</p>
      </Sheet>
    );
  }

  return (
    <Sheet title={`${stock.ticker} · ${stock.name}`} onClose={close}>
      <div className="sheet-free">
        <StatusChip status={statusOf(stock)} />
        {stock.feed ? (
          <dl className="kvs">
            <div className="kv">
              <dt>Last feed price</dt>
              <dd className="mono">{money(stock.feed.price)}</dd>
            </div>
            <div className="kv">
              <dt>Updated</dt>
              <dd>{utcAndLocal(stock.feed.updatedAt)}</dd>
            </div>
            <div className="kv">
              <dt>Multiplier</dt>
              <dd className="mono">{stock.multiplier}</dd>
            </div>
          </dl>
        ) : (
          <p className="muted">No price feed is configured for this token yet, so there is nothing to quote.</p>
        )}
      </div>

      {stock.feed ? (
        <PayButton
          primary
          label="Get live quote · $0.01"
          path={`/v1/quote?token=${stock.address}`}
          method="GET"
          onResult={(json, r) => {
            setQuote(json as unknown as QuoteResponse);
            setReceipt(r);
            keepAnswer(json);
          }}
        />
      ) : null}
      {stock.warnings?.length ? (
        <ul className="flags muted" aria-label="Warnings">
          {stock.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}

      {quote ? (
        <>
          <ResultCard r={quote} />
          {receipt ? <ReceiptLine r={receipt} /> : null}
          {quote.attestation ? <AttestationStrip requestId={quote.requestId} /> : null}
        </>
      ) : null}
    </Sheet>
  );
}
