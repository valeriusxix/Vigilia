import type { StockListItem } from "@vigilia/shared";

type Status = "LIVE" | "FROZEN" | "STALE" | "PAUSED" | "NONE";

const label: Record<Status, string> = {
  LIVE: "Live",
  FROZEN: "Frozen",
  STALE: "Stale",
  PAUSED: "Paused",
  NONE: "No feed",
};

/** Text plus a shape, never colour alone (AGENT.md 7.8). */
function Shape({ s }: { s: Status }) {
  const common = { width: 10, height: 10, viewBox: "0 0 10 10", "aria-hidden": true } as const;
  if (s === "LIVE") return <svg {...common}><circle cx="5" cy="5" r="4" fill="currentColor" /></svg>;
  if (s === "FROZEN") return <svg {...common}><path d="M5 0.5 L9.5 5 L5 9.5 L0.5 5 Z" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
  if (s === "STALE") return <svg {...common}><path d="M5 0.8 L9.4 9 L0.6 9 Z" fill="currentColor" /></svg>;
  return <svg {...common}><rect x="1" y="1" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
}

export function StatusChip({ status }: { status: Status }) {
  return (
    <span className={`chip chip-${status.toLowerCase()}`}>
      <Shape s={status} />
      {label[status]}
    </span>
  );
}

export const statusOf = (s: StockListItem): Status => (s.feed ? s.feed.status : "NONE");
