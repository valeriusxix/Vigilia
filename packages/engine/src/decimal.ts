// Tiny fixed-point helpers so onchain values stay in bigint until display (AGENT.md N2).

/** Parses a plain decimal string ("12.5") into an integer scaled by 10^decimals. Truncates extra digits. */
export function parseDecimal(s: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`not a plain decimal: "${s}"`);
  const [whole, frac = ""] = s.split(".");
  const fracPadded = (frac + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(fracPadded || "0");
}

/** Formats an integer scaled by 10^decimals, rounded half-up to `dp` places. */
export function formatScaled(value: bigint, decimals: number, dp: number): string {
  const negative = value < 0n;
  let v = negative ? -value : value;
  if (dp < decimals) {
    const drop = 10n ** BigInt(decimals - dp);
    v = (v + drop / 2n) / drop;
  } else if (dp > decimals) {
    v = v * 10n ** BigInt(dp - decimals);
  }
  const s = v.toString().padStart(dp + 1, "0");
  const whole = s.slice(0, s.length - dp);
  const frac = dp > 0 ? "." + s.slice(s.length - dp) : "";
  return (negative && v !== 0n ? "-" : "") + whole + frac;
}

/** Scaled bigint to a JS number (for statistics and display only). */
export function toNumber(value: bigint, decimals: number): number {
  return Number(value) / 10 ** decimals;
}

export function round(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/** Formats a JS number as a fixed decimal string (USD display). */
export function usd(n: number): string {
  return round(n, 2).toFixed(2);
}

export class NotFiniteError extends Error {}

/**
 * Throws when any number inside `value` is NaN or infinite, naming where it sits. An answer like
 * that means nothing, so it must fail before anyone pays for it (or for the advisory on top of it).
 */
export function assertFinite(value: unknown, path = "result"): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new NotFiniteError(`${path} is not a finite number`);
  } else if (typeof value === "string") {
    if (/^-?(NaN|Infinity)$/.test(value) || /^-?\d+(\.\d+)?e[+-]?\d+$/i.test(value)) throw new NotFiniteError(`${path} is not a plain number`);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => assertFinite(v, `${path}[${i}]`));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) assertFinite(v, `${path}.${k}`);
  }
}
