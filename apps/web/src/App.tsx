import { lazy, Suspense, useEffect } from "react";
import { Route, Routes } from "react-router";
import { Layout } from "./components/Layout";
import { getStocks } from "./lib/api";
import { StockSheet } from "./pages/StockSheet";
import { Watch } from "./pages/Watch";
import { useStore } from "./state/store";

const Lab = lazy(() => import("./pages/Lab").then((m) => ({ default: m.Lab })));
const Proof = lazy(() => import("./pages/Proof").then((m) => ({ default: m.Proof })));
const Agents = lazy(() => import("./pages/Agents").then((m) => ({ default: m.Agents })));

/** The stock list drives the rail and the lanterns. It refreshes every 30 s (AGENT.md 7.3). */
function useStockPolling() {
  const setStocks = useStore((s) => s.setStocks);
  const setError = useStore((s) => s.setStocksError);
  useEffect(() => {
    let stop = false;
    const load = () =>
      getStocks()
        .then((r) => !stop && setStocks(r.stocks, r.asOf))
        .catch((e: unknown) => !stop && setError(e instanceof Error ? e.message : String(e)));
    void load();
    const id = setInterval(() => void load(), 30_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [setStocks, setError]);
}

export function App() {
  useStockPolling();
  const page = (el: React.ReactNode) => <Suspense fallback={<p className="page muted">Loading…</p>}>{el}</Suspense>;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Watch />}>
          <Route path="stock/:address" element={<StockSheet />} />
        </Route>
        <Route path="/lab" element={page(<Lab />)} />
        <Route path="/proof" element={page(<Proof />)} />
        <Route path="/agents" element={page(<Agents />)} />
        <Route path="*" element={<p className="page">There's nothing at this address. The watch is on the home page.</p>} />
      </Route>
    </Routes>
  );
}
