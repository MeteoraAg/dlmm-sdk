import {
  BASIS_POINT_MAX,
  FEE_PRECISION,
  LIMIT_ORDER_FEE_SHARE,
  MAX_FEE_RATE,
} from "../constants";
import { sParameters, vParameters } from "../types";

export function getBaseFee(binStep: number, sParameter: sParameters) {
  return (
    BigInt(sParameter.baseFactor) *
    BigInt(binStep) *
    10n *
    10n ** BigInt(sParameter.baseFeePowerFactor)
  );
}

export function getVariableFee(
  binStep: number,
  sParameter: sParameters,
  vParameter: vParameters,
) {
  if (sParameter.variableFeeControl > 0) {
    const square_vfa_bin =
      (BigInt(vParameter.volatilityAccumulator) * BigInt(binStep)) ** 2n;
    const v_fee = BigInt(sParameter.variableFeeControl) * square_vfa_bin;

    return (v_fee + 99_999_999_999n) / 100_000_000_000n;
  }
  return 0n;
}

export function getTotalFee(
  binStep: number,
  sParameter: sParameters,
  vParameter: vParameters,
) {
  const totalFee =
    getBaseFee(binStep, sParameter) +
    getVariableFee(binStep, sParameter, vParameter);
  return totalFee > MAX_FEE_RATE ? MAX_FEE_RATE : totalFee;
}

export function computeFee(
  binStep: number,
  sParameter: sParameters,
  vParameter: vParameters,
  inAmount: bigint,
) {
  const totalFee = getTotalFee(binStep, sParameter, vParameter);
  const denominator = FEE_PRECISION - totalFee;

  return (inAmount * totalFee + denominator - 1n) / denominator;
}

export function computeFeeFromAmount(
  binStep: number,
  sParameter: sParameters,
  vParameter: vParameters,
  inAmountWithFees: bigint,
) {
  const totalFee = getTotalFee(binStep, sParameter, vParameter);
  return (inAmountWithFees * totalFee + (FEE_PRECISION - 1n)) / FEE_PRECISION;
}

export function computeProtocolFee(feeAmount: bigint, sParameter: sParameters) {
  return (
    (feeAmount * BigInt(sParameter.protocolShare)) / BigInt(BASIS_POINT_MAX)
  );
}

export function getExcludedFeeAmount(
  includedFeeAmount: bigint,
  tradeFeeNumerator: bigint,
): {
  excludedFeeAmount: bigint;
  fee: bigint;
} {
  const tradingFee =
    (includedFeeAmount * tradeFeeNumerator + (FEE_PRECISION - 1n)) /
    FEE_PRECISION;
  const excludedFeeAmount = includedFeeAmount - tradingFee;
  return {
    excludedFeeAmount,
    fee: tradingFee,
  };
}

export function getIncludedFeeAmount(
  excludedFeeAmount: bigint,
  tradeFeeNumerator: bigint,
): {
  includedFeeAmount: bigint;
  fee: bigint;
} {
  const denominator = FEE_PRECISION - tradeFeeNumerator;

  const includedFeeAmount =
    (excludedFeeAmount * FEE_PRECISION + (denominator - 1n)) / denominator;

  const fee = includedFeeAmount - excludedFeeAmount;
  return {
    includedFeeAmount,
    fee,
  };
}

export function splitFee(
  tradingFee: bigint,
  protocolShare: number,
  mmAmountIn: bigint,
  totalAmountIn: bigint,
  hasLimitOrderOut: boolean,
) {
  if (totalAmountIn === 0n) {
    return {
      fee: 0n,
      protocolFee: tradingFee,
    };
  }

  const mmFee =
    (tradingFee * mmAmountIn + (totalAmountIn - 1n)) / totalAmountIn;

  const totalLoFee = tradingFee - mmFee;

  // Without limit order output, makers earn nothing and the protocol takes the whole limit order part.
  const loFee = hasLimitOrderOut
    ? (totalLoFee * BigInt(LIMIT_ORDER_FEE_SHARE)) / BigInt(BASIS_POINT_MAX)
    : 0n;

  const loProtocolFee = totalLoFee - loFee;
  const mmProtocolFee =
    (mmFee * BigInt(protocolShare)) / BigInt(BASIS_POINT_MAX);

  const totalProtocolFee = loProtocolFee + mmProtocolFee;
  const totalUserFee = tradingFee - totalProtocolFee;

  return {
    fee: totalUserFee,
    protocolFee: totalProtocolFee,
  };
}
