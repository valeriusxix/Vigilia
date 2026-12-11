import { useEffect, useState } from "react";
import { duration, etLabel, localLabel } from "../lib/format";
import { marketClock } from "../lib/market";

export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/** "Stock feeds open, close in 2 h 14 m" or "Stock feeds closed, reopen Sun 20:00 ET (Mon 02:00 your time)". */
export function MarketClock() {
  const now = useNow();
  const c = marketClock(now);
  if (!c.at) return <p className="clock">Feed schedule unavailable.</p>;
  const local = localLabel(c.at);
  return (
    <p className="clock" aria-live="polite">
      {c.open ? (
        <>
          Stock feeds are <strong>open</strong>. They close in <span className="mono">{duration(c.at.getTime() - now.getTime())}</span>, at {etLabel(c.at)}
          {local ? <span className="muted"> ({local})</span> : null}.
        </>
      ) : (
        <>
          Stock feeds are <strong>closed</strong>. They reopen {etLabel(c.at)}
          {local ? <span className="muted"> ({local})</span> : null}, in <span className="mono">{duration(c.at.getTime() - now.getTime())}</span>.
        </>
      )}
    </p>
  );
}
