import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Outlet, useNavigate } from "react-router";
import { MarketClock } from "../components/MarketClock";
import { StockRail } from "../components/StockRail";
import { CHAIN } from "../lib/api";
import { useStore } from "../state/store";

const chainName = CHAIN === "base" ? "Base" : "Base Sepolia";

const Scene = lazy(() => import("../scene/Scene"));

function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

/** `/` The Watch. The poster paints first; the 3D chunk loads after it (AGENT.md 7.7). */
export function Watch() {
  const navigate = useNavigate();
  const webgl = useStore((s) => s.webgl);
  const setWebgl = useStore((s) => s.setWebgl);
  const [showScene, setShowScene] = useState(false);

  useEffect(() => {
    if (!webglAvailable()) {
      setWebgl(false);
      return;
    }
    const start = () => setShowScene(true);
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(start);
      return () => w.cancelIdleCallback?.(id);
    }
    const t = setTimeout(start, 200);
    return () => clearTimeout(t);
  }, [setWebgl]);

  return (
    <div className="watch">
      <div className="stage" aria-hidden="true">
        <div className="poster" />
        {webgl && showScene ? (
          <Suspense fallback={null}>
            <Scene onSelect={(address) => void navigate(`/stock/${address}`)} />
          </Suspense>
        ) : null}
      </div>

      <section className="watch-copy">
        <p className="eyebrow">
          <span className="eyebrow-dot" aria-hidden="true" /> Live on {chainName}
        </p>
        <h1>
          Tokenized stocks trade all weekend. <em className="accent">Their price feeds don't.</em>
        </h1>
        <p>
          Vigilia watches the gap: whether each feed is live or frozen, how far the stock could move before the market reopens, and what that does to a
          position. Each answer costs a few cents and is written to a ledger on Base.
        </p>
        {!webgl ? <p className="muted">This device can't draw the 3D view, so the list below has everything.</p> : null}
        <Link className="btn btn-primary" to="/lab">
          Open the Risk Lab
        </Link>
      </section>

      <div className="watch-bottom">
        <MarketClock />
        <StockRail />
      </div>

      <Outlet />
    </div>
  );
}
