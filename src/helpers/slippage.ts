import Decimal from "decimal.js";
import { U64_MAX } from "../constants";

/**
 * Caps a slippage percentage to be between 0 and 100.
 * @param slippage The slippage percentage to be capped.
 * @returns The capped slippage percentage.
 */
export function capSlippagePercentage(slippage: number) {
  if (slippage > 100) {
    slippage = 100;
  }

  if (slippage < 0) {
    slippage = 0;
  }

  return slippage;
}

/**
 * Given a slippage percentage and a bin step, calculate the maximum number of bins
 * that the user is willing to allow the active bin to drift from the target price.
 * 0 allows no drift.
 *
 * @param slippagePercentage The slippage percentage.
 * @param binStep The bin step of the pair.
 * @param maxActiveBinSlippage The number of bins to return when there is no slippage percentage.
 * @returns The maximum number of bins that the user is willing to allow the active bin to drift.
 */
export function getAndCapMaxActiveBinSlippage(
  slippagePercentage: number | null | undefined,
  binStep: number,
  maxActiveBinSlippage: number,
) {
  return slippagePercentage == null
    ? maxActiveBinSlippage
    : Math.ceil(slippagePercentage / (binStep / 100));
}

/**
 * Calculates the maximum amount of tokens after applying slippage to the given amount.
 *
 * @param amount The amount of tokens before slippage.
 * @param slippage The percentage of slippage to apply.
 * @returns The maximum amount of tokens after applying slippage. If the slippage is 100%, the maximum amount is U64_MAX.
 *
 **/
export function getSlippageMaxAmount(amount: bigint, slippage: number) {
  if (slippage == 100) {
    return U64_MAX;
  }

  const amountDecimal = new Decimal(amount.toString());

  const slippageAppliedAmount = BigInt(
    amountDecimal
      .mul(new Decimal(100 + slippage))
      .div(new Decimal(100))
      .floor()
      .toFixed(),
  );

  return slippageAppliedAmount;
}

/**
 * Calculates the minimum amount of tokens after applying slippage to the given amount.
 *
 * @param amount The amount of tokens before slippage.
 * @param slippage The percentage of slippage to apply.
 * @returns The minimum amount of tokens after applying slippage.
 */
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
