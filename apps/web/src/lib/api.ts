import type { AdviseResponse, QuoteResponse, RiskResponse, StockListItem } from "@vigilia/shared";

export const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:8402").replace(/\/$/, "");
export const CHAIN = (import.meta.env.VITE_CHAIN ?? "base-sepolia") as "base-sepolia" | "base";
export const LEDGER_ADDRESS = (import.meta.env.VITE_LEDGER_ADDRESS || null) as `0x${string}` | null;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { headers: { accept: "application/json" } });
  const json = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
  if (!res.ok) throw new ApiError(res.status, json.error?.code ?? "HTTP", json.error?.message ?? `Request failed (${res.status})`);
  return json as T;
}

export type StocksResponse = { asOf: string; stocks: StockListItem[] };
export const getStocks = () => getJson<StocksResponse>("/v1/stocks");

export type AttestationSummary = {
  requestId: string;
  requestIdHash: `0x${string}`;
  responseHash: `0x${string}`;
  route: string;
  token: string;
  ticker: string | null;
  status: "pending" | "confirmed" | "failed";
  chainId: number;
  txHash?: `0x${string}`;
  blockNumber?: number;
  createdAt: string;
  confirmedAt?: string;
};
/** `ledgerWriter` says whether the server is writing to the ledger at all ("off": pending stays pending). */
export type AttestationDetail = AttestationSummary & { response: Record<string, unknown>; ledgerWriter?: "on" | "off" };

export const getAttestations = (limit = 20) => getJson<{ attestations: AttestationSummary[] }>(`/v1/attestations?limit=${limit}`);
export const getAttestation = (id: string) => getJson<AttestationDetail>(`/v1/attestations/${id}`);

export type Stats = {
  routes: { route: string; external: { calls: number; revenueUsd: number }; own: { calls: number; revenueUsd: number } }[];
  totals: { external: { calls: number; revenueUsd: number }; own: { calls: number; revenueUsd: number } };
};
export const getStats = () => getJson<Stats>("/v1/stats");
export type ApiRoot = { name: string; network: string; ledger: { address: string; chainId: number } | null };
export const getRoot = () => getJson<ApiRoot>("/");

export type PaidResult = QuoteResponse | RiskResponse | AdviseResponse;
