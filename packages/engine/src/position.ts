import { normalCdf } from "./normal";
import { formatScaled, parseDecimal, round, toNumber, usd } from "./decimal";
import type { GapRisk, PositionInput, PositionRisk, Quote } from "./types";

const AMOUNT_DECIMALS = 18;

/**
 * Position risk (AGENT.md 6.5). Onchain-derived values stay in bigint until display.
 *   valueUsd          = amountTokens × price
 *   shares            = amountTokens × multiplier / 1e18
 *   liquidationPrice  = debtUsd / (amountTokens × liquidationLtv)
 *   breachProbability = Φ( ln(liquidationPrice / price) / sigmaGap )
 */
export function computePositionRisk(pos: PositionInput, quote: Quote, gap: GapRisk): PositionRisk {
  const amount = parseDecimal(pos.amountTokens, AMOUNT_DECIMALS);
  if (amount <= 0n) throw new Error("amountTokens must be > 0");

  // value: amount(18) × answer(d) -> 18 + d decimals
  const valueScaled = amount * quote.answer;
  const valueDecimals = AMOUNT_DECIMALS + quote.decimals;
  const valueUsdNum = toNumber(valueScaled, valueDecimals);
  const price = toNumber(quote.answer, quote.decimals);

  // shares: amount(18) × multiplier(18) / 1e18 -> 18 decimals
  const sharesScaled = (amount * quote.multiplierWad) / 10n ** 18n;

  const out: PositionRisk = {
    valueUsd: formatScaled(valueScaled, valueDecimals, 2),
    shares: trimZeros(formatScaled(sharesScaled, 18, 8)),
    liquidatableNow: false,
  };

  if (pos.entryPrice !== undefined) {
    const entry = parseDecimal(pos.entryPrice, quote.decimals);
    const pnlScaled = (quote.answer - entry) * amount; // d + 18 decimals
    out.pnlUsd = formatScaled(pnlScaled, quote.decimals + AMOUNT_DECIMALS, 2);
  }

  if (pos.debtUsd !== undefined) {
    if (pos.liquidationLtv === undefined) throw new Error("liquidationLtv is required when debtUsd is set");
    const debt = Number(pos.debtUsd);
    const liqLtv = Number(pos.liquidationLtv);
    const amountNum = toNumber(amount, AMOUNT_DECIMALS);
    const liquidationPrice = debt / (amountNum * liqLtv);

    out.ltv = round(debt / valueUsdNum, 4);
    out.liquidationPrice = usd(liquidationPrice);
    out.distancePct = round(((price - liquidationPrice) / price) * 100, 2);

    if (price <= liquidationPrice) {
      out.liquidatableNow = true;
      out.breachProbability = null;
    } else if (gap.sigmaGap !== null && gap.sigmaGap > 0) {
      out.breachProbability = round(normalCdf(Math.log(liquidationPrice / price) / gap.sigmaGap), 3);
    } else {
      out.breachProbability = null;
    }

    if (pos.borrowAprPct !== undefined) {
      const carry = debt * (Number(pos.borrowAprPct) / 100) * (gap.hoursToReopen / 8760);
      out.carryToReopenUsd = usd(carry);
    }
  } else if (gap.move95 !== null) {
    out.drawdown95Usd = usd(valueUsdNum * (1 - Math.exp(-gap.move95)));
  }

  return out;
}

function trimZeros(s: string): string {
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
