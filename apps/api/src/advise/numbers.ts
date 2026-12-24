// Rule N10, checked in code: every figure in the advisory must be one the engine produced.
// The prompt asks Claude not to compute or change numbers; this is what makes that true for the
// answer a customer pays for. It reads digits only, so a figure written out in words is not caught.
import type { Advisory, RiskResponse } from "@vigilia/shared";

type Kind = "money" | "percent" | "plain";
interface Figure {
  text: string;
  kind: Kind;
  value: number;
  decimals: number;
}

const num = (s: string) => Number(s.replace(/,/g, ""));

/** "24/7" and "24/5" name trading weeks, "95%" the confidence level behind every 95% move. */
const TRADING_WEEK = /\b24\s*\/\s*[57]\b/g;
const CONFIDENCE_LEVEL = 95;
const newYork = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", day: "numeric", hour: "numeric", minute: "numeric", hour12: true });

export function figuresIn(text: string): Figure[] {
  const out: Figure[] = [];
  const re = /(\$\s?)?(\d[\d,]*(?:\.\d+)?|\.\d+)(\s?(?:%|percent\b|percentage points?\b|USD\b|dollars?\b|[kKmMbB]\b|thousand\b|million\b|billion\b))?/g;
  for (const m of text.replace(TRADING_WEEK, " ").matchAll(re)) {
    const digits = m[2]!.replace(/,+$/, "");
    const unit = (m[3] ?? "").trim().toLowerCase();
    const scale = /^(k|thousand)$/.test(unit) ? 1e3 : /^(m|million)$/.test(unit) ? 1e6 : /^(b|billion)$/.test(unit) ? 1e9 : 1;
    const kind: Kind = m[1] || /^(usd|dollars?)$/.test(unit) ? "money" : /^(%|percent)/.test(unit) ? "percent" : "plain";
    out.push({ text: m[0].trim(), kind, value: num(digits) * scale, decimals: (digits.split(".")[1] ?? "").length - Math.log10(scale) });
  }
  return out;
}

/** The figures Claude was given, by how they may be written. Losses may be stated without the sign. */
function allowed(input: Omit<RiskResponse, "attestation">): Record<Kind, number[]> {
  const money = new Set<number>();
  const percent = new Set<number>([CONFIDENCE_LEVEL]);
  const plain = new Set<number>();
  const add = (set: Set<number>, v: string | number | null | undefined) => {
    if (v === null || v === undefined || v === "") return;
    const n = Math.abs(Number(v));
    if (Number.isFinite(n)) set.add(n);
  };
  const g = input.gapRisk;
  const p = input.position;
  for (const v of [input.feed.price, input.sharePrice, p.valueUsd, p.pnlUsd, p.liquidationPrice, p.carryToReopenUsd, p.drawdown95Usd]) add(money, v);
  for (const v of [g.move95Pct, p.distancePct]) add(percent, v);
  // Shares of one, which read naturally as percentages.
  for (const v of [p.ltv, p.breachProbability, g.sigmaHourly, g.sigmaGap, g.observedGapSigma]) {
    add(plain, v);
    if (v !== null && v !== undefined) add(percent, v * 100);
  }
  for (const v of [input.multiplier, p.shares, g.kappa, input.feed.ageSeconds, g.hoursToReopen]) add(plain, v);
  // The same length of time in the units people use.
  for (const s of [input.feed.ageSeconds, g.hoursToReopen * 3600]) for (const unit of [60, 3600, 86_400]) add(plain, s / unit);

  // The same moments on a New York clock, which is how the flags speak of them.
  for (const iso of [input.asOf, input.feed.updatedAt, input.feed.nextExpectedLiveAt]) {
    if (!iso) continue;
    for (const part of newYork.formatToParts(new Date(iso))) if (/^\d+$/.test(part.value)) add(plain, part.value);
  }

  // Dates, times and figures inside the flags and warnings the engine wrote.
  const strings = [input.asOf, input.feed.updatedAt, input.feed.nextExpectedLiveAt ?? "", input.token.name, input.token.ticker, ...input.flags.map((f) => f.text), ...input.warnings];
  for (const s of strings) {
    for (const t of s.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)/g)) {
      const h = Number(t[1]);
      for (const v of [h, h % 12 === 0 ? 12 : h % 12, Number(t[2])]) plain.add(v);
    }
    for (const f of figuresIn(s.replace(/[-:TZ]/g, " "))) (f.kind === "percent" ? percent : f.kind === "money" ? money : plain).add(f.value);
  }
  return { money: [...money], percent: [...percent], plain: [...plain, ...money, ...percent] };
}

/**
 * The same figure, or the same figure written with fewer digits: 5.0713 as 5.07, 5.1 or 5, and 9226
 * as 9,200 (never more than 1% off). Rounding may not turn a risk into 0 or a part into the whole.
 */
function matches(f: Figure, v: number): boolean {
  const off = Math.abs(f.value - v);
  if (f.value === 0) return v < 0.05;
  if (f.value === 1 && v < 0.95) return false;
  if (off <= 0.5 * 10 ** -f.decimals * (1 + 1e-9)) return true;
  const zeros = f.decimals === 0 ? /0*$/.exec(String(f.value))![0].length : 0;
  return zeros > 0 && off <= 0.5 * 10 ** zeros && off <= 0.01 * v;
}

/** The figures in the advisory that are not in the input. Empty means every number checks out. */
export function unknownFigures(advisory: Omit<Advisory, "model">, input: Omit<RiskResponse, "attestation">): string[] {
  const ok = allowed(input);
  const text = [advisory.headline, advisory.summary, ...advisory.watchItems, advisory.whatWouldChangeThis];
  return text.flatMap(figuresIn).filter((f) => !ok[f.kind].some((v) => matches(f, v))).map((f) => f.text);
}
