import { formatScaled, toNumber } from "./decimal";
import type { Quote } from "./types";

const WAD = 10n ** 18n;

/** price = answer / 10^decimals: USD per token, total return (already × multiplier). */
export function priceNumber(q: Quote): number {
  return toNumber(q.answer, q.decimals);
}

export function priceString(q: Quote, dp = 2): string {
  return formatScaled(q.answer, q.decimals, dp);
}

/** sharesPerToken = multiplier / 1e18, as an 18-decimal string. */
export function multiplierString(multiplierWad: bigint): string {
  return formatScaled(multiplierWad, 18, 18);
}

/** sharePrice = price / sharesPerToken, computed in bigint then formatted. */
export function sharePriceString(q: Quote, dp = 2): string {
  if (q.multiplierWad <= 0n) throw new Error("multiplier must be positive");
  // answer (decimals) * WAD / multiplier -> still `decimals` scaled
  const scaled = (q.answer * WAD) / q.multiplierWad;
  return formatScaled(scaled, q.decimals, dp);
}
