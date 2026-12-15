import type { AdviseResponse, QuoteResponse, RiskResponse } from "@vigilia/shared";
import { money, pct, utcAndLocal } from "../lib/format";
import { StatusChip } from "./StatusChip";

const bandText: Record<string, string> = {
  UNKNOWN: "Unknown",
  LOW: "Low",
  MODERATE: "Moderate",
  HIGH: "High",
  SEVERE: "Severe",
};

function Row({ k, v, mono = true }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="kv">
      <dt>{k}</dt>
      <dd className={mono ? "mono" : undefined}>{v}</dd>
    </div>
  );
}

/** One card for all three paid answers. Every number is DOM text (N13). */
export function ResultCard({ r }: { r: QuoteResponse | RiskResponse | AdviseResponse }) {
  const g = r.gapRisk;
  // While the session is open the engine reads risk over the next hour; while it is closed, up to
  // the reopen. An open session is the one with no reopen time (a paused feed never has one, so
  // there the engine's own one-hour default tells them apart).
  const moving = r.feed.status === "PAUSED" ? g.hoursToReopen === 1 : r.feed.nextExpectedLiveAt === null;
  const horizon = moving ? "over the next hour" : "before the open";
  const pos = "position" in r ? r.position : null;
  const adv = "advisory" in r ? r.advisory : null;

  return (
    <article className="panel result" aria-label={`${r.token.ticker} result`}>
      {adv ? (
        <header className="advisory">
          <h3>{adv.headline}</h3>
          <p>{adv.summary}</p>
          {adv.watchItems.length ? (
            <ul>
              {adv.watchItems.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          ) : null}
          <p className="muted">What would change this: {adv.whatWouldChangeThis}</p>
        </header>
      ) : null}

      <div className="result-head">
        <h3>
          {r.token.ticker} <span className="muted">{r.token.name}</span>
        </h3>
        <StatusChip status={r.feed.status} />
      </div>

      <dl className="kvs">
        <Row k="Token price" v={money(r.feed.price)} />
        <Row k="Implied share price" v={money(r.sharePrice)} />
        <Row k="Multiplier" v={r.multiplier} />
        <Row k="Feed updated" v={utcAndLocal(r.feed.updatedAt)} mono={false} />
        <Row k={moving ? "Price risk over the next hour" : "Gap risk before the open"} v={bandText[g.band] ?? g.band} mono={false} />
        {g.move95Pct !== null ? <Row k={`Move it could make ${horizon} (95%)`} v={pct(g.move95Pct)} /> : null}
        {moving ? null : <Row k="Hours to reopen" v={g.hoursToReopen.toFixed(1)} />}
        {pos ? (
          <>
            <Row k="Position value" v={money(pos.valueUsd)} />
            {pos.pnlUsd !== undefined ? <Row k="Profit or loss" v={money(pos.pnlUsd)} /> : null}
            {pos.ltv !== undefined ? <Row k="Loan to value" v={pct(pos.ltv * 100)} /> : null}
            {pos.liquidationPrice !== undefined ? <Row k="Liquidation price" v={money(pos.liquidationPrice)} /> : null}
            {pos.distancePct !== undefined ? <Row k="Distance to liquidation" v={pct(pos.distancePct)} /> : null}
            {pos.breachProbability !== undefined && pos.breachProbability !== null ? (
              <Row k={`Chance of liquidation ${horizon}`} v={pct(pos.breachProbability * 100)} />
            ) : null}
            {pos.carryToReopenUsd !== undefined ? <Row k={moving ? "Interest over the next hour" : "Interest until the open"} v={money(pos.carryToReopenUsd)} /> : null}
            {pos.drawdown95Usd !== undefined ? <Row k="Bad-case drawdown (95%)" v={money(pos.drawdown95Usd)} /> : null}
          </>
        ) : null}
      </dl>

      {pos?.liquidatableNow ? (
        <p className="alert" role="alert">
          At the last feed price this position can already be liquidated.
        </p>
      ) : null}

      {r.flags.length ? (
        <ul className="flags" aria-label="Flags">
          {r.flags.map((f) => (
            <li key={f.code}>{f.text}</li>
          ))}
        </ul>
      ) : null}
      {r.warnings.length ? (
        <ul className="flags muted" aria-label="Warnings">
          {r.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      ) : null}
      <p className="fine">{r.disclaimer}</p>
    </article>
  );
}
