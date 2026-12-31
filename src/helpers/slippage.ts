import Decimal from "decimal.js";
import { U64_MAX } from "../constants";

/** Limits a slippage percentage to 0 to 100. */
export function capSlippagePercentage(slippage: number) {
  if (slippage > 100) {
    slippage = 100;
  }

  if (slippage < 0) {
    slippage = 0;
  }

  return slippage;
}

/** The number of bins the active bin can move for a slippage percentage. 0 allows no movement, and no percentage gives `maxActiveBinSlippage`. */
export function getAndCapMaxActiveBinSlippage(
  slippagePercentage: number | null | undefined,
  binStep: number,
  maxActiveBinSlippage: number,
) {
  return slippagePercentage == null
    ? maxActiveBinSlippage
    : Math.ceil(slippagePercentage / (binStep / 100));
}

/** `amount` plus the slippage percentage. 100 gives `U64_MAX`. */
export function getSlippageMaxAmount(amount: bigint, slippage: number) {
  if (slippage == 100) {
    return U64_MAX;
  }

  const amountDecimal = new Decimal(amount.toString());

  return BigInt(
    amountDecimal
      .mul(new Decimal(100 + slippage))
      .div(new Decimal(100))
      .floor()
      .toFixed(),
  );
}

/** `amount` minus the slippage percentage. */
export function getSlippageMinAmount(amount: bigint, slippage: number) {
  const amountDecimal = new Decimal(amount.toString());
  return BigInt(
    amountDecimal
      .mul(new Decimal(100 - slippage))
      .div(new Decimal(100))
      .ceil()
      .toFixed(),
  );
}
