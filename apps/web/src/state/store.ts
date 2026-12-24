import type { StockListItem } from "@vigilia/shared";
import { create } from "zustand";

export type Tier = "high" | "low";

type State = {
  stocks: StockListItem[];
  stocksAsOf: string | null;
  stocksError: string | null;
  selectedToken: string | null;
  hoveredToken: string | null;
  tier: Tier;
  reducedMotion: boolean;
  webgl: boolean;
  wallet: { address: `0x${string}` | null; chainId: number | null };
  /** Answers paid for in this tab, by request id, so the Ledger page can check the copy that was received. */
  answers: Record<string, Record<string, unknown>>;
  keepAnswer: (json: Record<string, unknown>) => void;
  setStocks: (s: StockListItem[], asOf: string) => void;
  setStocksError: (e: string | null) => void;
  select: (t: string | null) => void;
  hover: (t: string | null) => void;
  setTier: (t: Tier) => void;
  setWebgl: (ok: boolean) => void;
  setWallet: (w: Partial<State["wallet"]>) => void;
};

/**
 * Two lists are the same if nothing a reader sees has changed. `ageSeconds` moves on every poll
 * and the page works ages out from `updatedAt` itself, so it is left out of the comparison.
 */
function sameStocks(a: StockListItem[], b: StockListItem[]): boolean {
  if (a.length !== b.length) return false;
  const key = (s: StockListItem) => JSON.stringify({ ...s, feed: s.feed ? { ...s.feed, ageSeconds: 0 } : null });
  return a.every((s, i) => key(s) === key(b[i]!));
}

const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const useStore = create<State>((set) => ({
  stocks: [],
  stocksAsOf: null,
  stocksError: null,
  selectedToken: null,
  hoveredToken: null,
  tier: "high",
  reducedMotion: reduced,
  webgl: true,
  wallet: { address: null, chainId: null },
  answers: {},
  keepAnswer: (json) => set((s) => (typeof json.requestId === "string" ? { answers: { ...s.answers, [json.requestId]: json } } : s)),
  // Keep the same array when nothing changed, so the scene and rail do not redo their work every poll.
  setStocks: (stocks, stocksAsOf) => set((s) => ({ stocks: sameStocks(s.stocks, stocks) ? s.stocks : stocks, stocksAsOf, stocksError: null })),
  setStocksError: (stocksError) => set({ stocksError }),
  select: (selectedToken) => set({ selectedToken }),
  hover: (hoveredToken) => set({ hoveredToken }),
  setTier: (tier) => set({ tier }),
  setWebgl: (webgl) => set({ webgl }),
  setWallet: (w) => set((s) => ({ wallet: { ...s.wallet, ...w } })),
}));
