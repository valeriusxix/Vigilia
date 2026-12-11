const ET = "America/New_York";
export const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function money(s: string | number | undefined | null, dp = 2): string {
  if (s === undefined || s === null || s === "") return "–";
  const n = typeof s === "number" ? s : Number(s);
  if (!Number.isFinite(n)) return String(s);
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function pct(n: number | null | undefined, dp = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return `${n.toFixed(dp)}%`;
}

export function shortAddr(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${mm} m`;
  return `${mm} m`;
}

export function ago(iso: string, now: Date): string {
  const s = (now.getTime() - new Date(iso).getTime()) / 1000;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** "Fri 20:00 ET" */
export function etLabel(d: Date): string {
  const s = d.toLocaleString("en-US", { timeZone: ET, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  return `${s} ET`;
}

/** "02:00 your time" (only when the visitor is not in New York) */
export function localLabel(d: Date): string | null {
  if (localZone === ET) return null;
  const s = d.toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  return `${s} your time`;
}

export function utcAndLocal(iso: string): string {
  const d = new Date(iso);
  return `${d.toISOString().replace("T", " ").slice(0, 16)} UTC, ${d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} local`;
}
