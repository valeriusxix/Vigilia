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
  attestationPulses: string[];
  wallet: { address: `0x${string}` | null; chainId: number | null };
  setStocks: (s: StockListItem[], asOf: string) => void;
  setStocksError: (e: string | null) => void;
  select: (t: string | null) => void;
  hover: (t: string | null) => void;
  setTier: (t: Tier) => void;
  setWebgl: (ok: boolean) => void;
  pulse: (requestId: string) => void;
  setWallet: (w: Partial<State["wallet"]>) => void;
};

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
  attestationPulses: [],
  wallet: { address: null, chainId: null },
  setStocks: (stocks, stocksAsOf) => set({ stocks, stocksAsOf, stocksError: null }),
  setStocksError: (stocksError) => set({ stocksError }),
  select: (selectedToken) => set({ selectedToken }),
  hover: (hoveredToken) => set({ hoveredToken }),
  setTier: (tier) => set({ tier }),
  setWebgl: (webgl) => set({ webgl }),
  pulse: (id) => set((s) => ({ attestationPulses: [...s.attestationPulses.slice(-8), id] })),
  setWallet: (w) => set((s) => ({ wallet: { ...s.wallet, ...w } })),
}));
