import { Link } from "react-router";
import { ago, money, utcAndLocal } from "../lib/format";
import { useStore } from "../state/store";
import { useNow } from "./MarketClock";
import { StatusChip, statusOf } from "./StatusChip";
import type { StockListItem } from "@vigilia/shared";

function feedLine(s: StockListItem, now: Date): string {
  if (!s.feed) return s.feedError ?? "No price feed configured yet";
  if (s.feed.status === "FROZEN") return `Frozen, last update ${ago(s.feed.updatedAt, now)}`;
  return `Updated ${ago(s.feed.updatedAt, now)}`;
}

/** The accessible mirror of the lanterns (AGENT.md 7.4). Focus here highlights the lantern. */
export function StockRail() {
  const stocks = useStore((s) => s.stocks);
  const error = useStore((s) => s.stocksError);
  const hovered = useStore((s) => s.hoveredToken);
  const hover = useStore((s) => s.hover);
  const asOf = useStore((s) => s.stocksAsOf);
  const now = useNow();

  if (error && stocks.length === 0) {
    return (
      <div className="rail rail-empty" role="status">
        Price feeds could not be read just now ({error}). The page retries every 30 seconds.
      </div>
    );
  }
  if (stocks.length === 0) {
    return (
      <div className="rail rail-empty" role="status">
        Reading the stock list from Base…
      </div>
    );
  }

  return (
    <nav className="rail" aria-label="Tokenized stocks">
      {error ? (
        <p className="rail-stale" role="status">
          Couldn't refresh ({error}). Showing the list from {asOf ? utcAndLocal(asOf) : "earlier"}; it retries every 30 seconds.
        </p>
      ) : null}
      <ul>
        {stocks.map((s) => (
          <li key={s.address}>
            <Link
              to={`/stock/${s.address}`}
              className={`rail-item${hovered === s.address ? " is-hovered" : ""}`}
              onMouseEnter={() => hover(s.address)}
              onMouseLeave={() => hover(null)}
              onFocus={() => hover(s.address)}
              onBlur={() => hover(null)}
            >
              <span className="rail-ticker">{s.ticker}</span>
              <span className="rail-price mono">{s.feed ? money(s.feed.price) : "–"}</span>
              <StatusChip status={statusOf(s)} />
              <span className="rail-age">{feedLine(s, now)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
