import Decimal from "decimal.js";
import { Address } from "@solana/kit";
import { BASIS_POINT_MAX, MAX_EXTRA_BIN_ARRAYS } from "../constants";
import type { DLMM } from "../dlmm";
import { DlmmSdkError } from "../errors";
import {
  findNextBinArrayWithLiquidity,
  getBinArrayLowerUpperBinId,
  getBinFromBinArray,
} from "../helpers/binArray";
import { getFeeMode, isSupportLimitOrder } from "../helpers/lbPair";
import {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
} from "../helpers/token2022";
import {
  getAmountOut,
  getBinMaxAmountOut,
  swapExactInQuoteAtBin,
  swapExactOutQuoteAtBin,
} from "../math/bin";
import { computeFeeFromAmount } from "../math/fee";
import { getPriceOfBinByBinId } from "../math/price";
import {
  Bin,
  BinArrayAccount,
  sParameters,
  SwapQuote,
  SwapQuoteExactOut,
  vParameters,
} from "../types";

function assertMaxExtraBinArrays(maxExtraBinArrays: number) {
  if (maxExtraBinArrays < 0 || maxExtraBinArrays > MAX_EXTRA_BIN_ARRAYS) {
    throw new DlmmSdkError(
      "INVALID_MAX_EXTRA_BIN_ARRAYS",
      `maxExtraBinArrays must be a value between 0 and ${MAX_EXTRA_BIN_ARRAYS}`,
    );
  }
}

/** The pair state a quote starts from. */
function prepareQuote(dlmm: DLMM, swapForY: boolean) {
  const vParameterClone = Object.assign({}, dlmm.lbPair.vParameters);
  const sParameters = dlmm.lbPair.parameters;
  const supportLimitOrder = isSupportLimitOrder(dlmm.lbPair);
  const feeOnInput = getFeeMode(dlmm.lbPair, swapForY).feeOnInput;

  updateReference(
    dlmm.lbPair.activeId,
    vParameterClone,
    sParameters,
    Number(dlmm.clock.unixTimestamp),
  );

  return {
    vParameterClone,
    binStep: dlmm.lbPair.binStep,
    sParameters,
    supportLimitOrder,
    feeOnInput,
  };
}

function findNextBinArray(
  dlmm: DLMM,
  swapForY: boolean,
  activeId: number,
  binArrays: BinArrayAccount[],
) {
  return findNextBinArrayWithLiquidity(
    swapForY,
    activeId,
    dlmm.lbPair,
    dlmm.binArrayBitmapExtension?.account ?? null,
    binArrays,
  );
}

/** Adds up to `count` bin arrays beyond the ones the quote reads. */
function addExtraBinArrays(
  dlmm: DLMM,
  swapForY: boolean,
  activeId: number,
  binArrays: BinArrayAccount[],
  binArraysForSwap: Set<Address>,
  count: number,
) {
  let added = 0;
  while (added < count) {
    const binArray = findNextBinArray(dlmm, swapForY, activeId, binArrays);
    if (binArray == null) break;

    if (binArraysForSwap.has(binArray.publicKey)) {
      activeId = swapForY ? activeId - 1 : activeId + 1;
    } else {
      binArraysForSwap.add(binArray.publicKey);
      added++;
      const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
        binArray.account.index,
      );
      activeId = swapForY ? lowerBinId - 1 : upperBinId + 1;
    }
  }
}

export function swapQuoteExactOut(
  dlmm: DLMM,
  outAmount: bigint,
  swapForY: boolean,
  allowedSlippage: number,
  binArrays: BinArrayAccount[],
  maxExtraBinArrays: number = 0,
): SwapQuoteExactOut {
  const [inMint, outMint] = swapForY
    ? [dlmm.tokenX.mint, dlmm.tokenY.mint]
    : [dlmm.tokenY.mint, dlmm.tokenX.mint];

  let outAmountLeft = calculateTransferFeeIncludedAmount(
    outAmount,
    outMint,
    dlmm.clock.epoch,
  ).amount;

  assertMaxExtraBinArrays(maxExtraBinArrays);

  const {
    vParameterClone,
    binStep,
    sParameters,
    supportLimitOrder,
    feeOnInput,
  } = prepareQuote(dlmm, swapForY);
  let activeId = dlmm.lbPair.activeId;

  let startBinId: number | null = null;
  const binArraysForSwap = new Set<Address>();
  let actualInAmount: bigint = 0n;
  let feeAmount: bigint = 0n;
  let protocolFeeAmount: bigint = 0n;

  while (outAmountLeft !== 0n) {
    const binArrayAccountToSwap = findNextBinArray(
      dlmm,
      swapForY,
      activeId,
      binArrays,
    );

    if (binArrayAccountToSwap == null) {
      throw new DlmmSdkError(
        "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
        "Insufficient liquidity in binArrays",
      );
    }

    binArraysForSwap.add(binArrayAccountToSwap.publicKey);

    const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
      binArrayAccountToSwap.account.index,
    );
    // The bins up to the array with liquidity are empty
    if (activeId < lowerBinId || activeId > upperBinId) {
      activeId = swapForY ? upperBinId : lowerBinId;
    }

    const bin = getBinFromBinArray(activeId, binArrayAccountToSwap.account);

    const maxOutAmount = getBinMaxAmountOut(bin, swapForY, supportLimitOrder);

    if (maxOutAmount !== 0n) {
      updateVolatilityAccumulator(vParameterClone, sParameters, activeId);

      const { amountIn, amountOut, fee, protocolFee } = swapExactOutQuoteAtBin(
        bin,
        binStep,
        sParameters,
        vParameterClone,
        outAmountLeft,
        swapForY,
        supportLimitOrder,
        feeOnInput,
      );

      if (amountIn !== 0n) {
        outAmountLeft = outAmountLeft - amountOut;
        actualInAmount = actualInAmount + amountIn;
        feeAmount = feeAmount + fee;
        protocolFeeAmount = protocolFeeAmount + protocolFee;
        startBinId ??= activeId;
      }
    }

    if (outAmountLeft !== 0n) {
      activeId = swapForY ? activeId - 1 : activeId + 1;
    }
  }

  const startPrice = getPriceOfBinByBinId(
    startBinId ?? activeId,
    dlmm.lbPair.binStep,
  );
  const endPrice = getPriceOfBinByBinId(activeId, dlmm.lbPair.binStep);

  const priceImpact = startPrice
    .sub(endPrice)
    .abs()
    .div(startPrice)
    .mul(new Decimal(100));

  actualInAmount = calculateTransferFeeIncludedAmount(
    actualInAmount,
    inMint,
    dlmm.clock.epoch,
  ).amount;

  const maxInAmount =
    (actualInAmount * BigInt(BASIS_POINT_MAX + Math.trunc(allowedSlippage))) /
    BigInt(BASIS_POINT_MAX);

  addExtraBinArrays(
    dlmm,
    swapForY,
    activeId,
    binArrays,
    binArraysForSwap,
    maxExtraBinArrays,
  );

  const binArraysPubkey = Array.from(binArraysForSwap);

  return {
    inAmount: actualInAmount,
    maxInAmount,
    outAmount,
    priceImpact,
    fee: feeAmount,
    protocolFee: protocolFeeAmount,
    binArraysPubkey,
  };
}

export function swapQuote(
  dlmm: DLMM,
  inAmount: bigint,
  swapForY: boolean,
  allowedSlippage: number,
  binArrays: BinArrayAccount[],
  isPartialFill?: boolean,
  maxExtraBinArrays: number = 0,
): SwapQuote {
  assertMaxExtraBinArrays(maxExtraBinArrays);

  const [inMint, outMint] = swapForY
    ? [dlmm.tokenX.mint, dlmm.tokenY.mint]
    : [dlmm.tokenY.mint, dlmm.tokenX.mint];

  const transferFeeExcludedAmountIn = calculateTransferFeeExcludedAmount(
    inAmount,
    inMint,
    dlmm.clock.epoch,
  ).amount;

  let inAmountLeft = transferFeeExcludedAmountIn;

  const {
    vParameterClone,
    binStep,
    sParameters,
    supportLimitOrder,
    feeOnInput,
  } = prepareQuote(dlmm, swapForY);
  let activeId = dlmm.lbPair.activeId;

  let startBin: Bin | null = null;
  const binArraysForSwap = new Set<Address>();
  let totalOutAmount: bigint = 0n;
  let feeAmount: bigint = 0n;
  let protocolFeeAmount: bigint = 0n;
  let lastFilledActiveBinId = activeId;

  while (inAmountLeft !== 0n) {
    const binArrayAccountToSwap = findNextBinArray(
      dlmm,
      swapForY,
      activeId,
      binArrays,
    );

    if (binArrayAccountToSwap == null) {
      if (isPartialFill) break;

      throw new DlmmSdkError(
        "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
        "Insufficient liquidity in binArrays for swapQuote",
      );
    }

    binArraysForSwap.add(binArrayAccountToSwap.publicKey);

    const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
      binArrayAccountToSwap.account.index,
    );
    // The bins up to the array with liquidity are empty
    if (activeId < lowerBinId || activeId > upperBinId) {
      activeId = swapForY ? upperBinId : lowerBinId;
    }

    const bin = getBinFromBinArray(activeId, binArrayAccountToSwap.account);

    const maxAmountOut = getBinMaxAmountOut(bin, swapForY, supportLimitOrder);

    if (maxAmountOut !== 0n) {
      updateVolatilityAccumulator(vParameterClone, sParameters, activeId);

      const { amountIn, amountOut, fee, protocolFee } = swapExactInQuoteAtBin(
        bin,
        binStep,
        sParameters,
        vParameterClone,
        inAmountLeft,
        swapForY,
        supportLimitOrder,
        feeOnInput,
      );

      if (amountIn !== 0n) {
        inAmountLeft = inAmountLeft - amountIn;
        totalOutAmount = totalOutAmount + amountOut;
        feeAmount = feeAmount + fee;
        protocolFeeAmount = protocolFeeAmount + protocolFee;

        if (!startBin) {
          startBin = bin;
        }

        lastFilledActiveBinId = activeId;
      }
    }

    if (inAmountLeft !== 0n) {
      activeId = swapForY ? activeId - 1 : activeId + 1;
    }
  }

  if (!startBin) {
    throw new DlmmSdkError(
      "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
      "Insufficient liquidity",
    );
  }

  const actualInAmount = transferFeeExcludedAmountIn - inAmountLeft;

  let transferFeeIncludedInAmount = calculateTransferFeeIncludedAmount(
    actualInAmount,
    inMint,
    dlmm.clock.epoch,
  ).amount;

  transferFeeIncludedInAmount =
    transferFeeIncludedInAmount > inAmount
      ? inAmount
      : transferFeeIncludedInAmount;

  const transferFeeExcludedAmountOut = calculateTransferFeeExcludedAmount(
    totalOutAmount,
    outMint,
    dlmm.clock.epoch,
  ).amount;

  if (transferFeeExcludedAmountOut === 0n) {
    throw new DlmmSdkError("SWAP_QUOTE_ZERO_OUTPUT", "The output amount is 0");
  }

  const excludeFee = (amount: bigint) =>
    amount -
    computeFeeFromAmount(binStep, sParameters, vParameterClone, amount);
  const outAmountWithoutSlippage = feeOnInput
    ? getAmountOut(startBin, excludeFee(actualInAmount), swapForY)
    : excludeFee(getAmountOut(startBin, actualInAmount, swapForY));

  const priceImpact = new Decimal(totalOutAmount.toString())
    .sub(new Decimal(outAmountWithoutSlippage.toString()))
    .div(new Decimal(outAmountWithoutSlippage.toString()))
    .mul(new Decimal(100))
    .abs();

  const endPrice = getPriceOfBinByBinId(
    lastFilledActiveBinId,
    dlmm.lbPair.binStep,
  );

  addExtraBinArrays(
    dlmm,
    swapForY,
    activeId,
    binArrays,
    binArraysForSwap,
    maxExtraBinArrays,
  );

  const binArraysPubkey = Array.from(binArraysForSwap);
  const minOutAmount =
    (transferFeeExcludedAmountOut *
      BigInt(BASIS_POINT_MAX - Math.trunc(allowedSlippage))) /
    BigInt(BASIS_POINT_MAX);

  return {
    consumedInAmount: transferFeeIncludedInAmount,
    outAmount: transferFeeExcludedAmountOut,
    fee: feeAmount,
    protocolFee: protocolFeeAmount,
    minOutAmount,
    priceImpact,
    binArraysPubkey,
    endPrice,
    feeOnInput,
  };
}

export function updateVolatilityAccumulator(
  vParameter: vParameters,
  sParameter: sParameters,
  activeId: number,
) {
  const deltaId = Math.abs(vParameter.indexReference - activeId);
  const newVolatilityAccumulator =
    vParameter.volatilityReference + deltaId * BASIS_POINT_MAX;

  vParameter.volatilityAccumulator = Math.min(
    newVolatilityAccumulator,
    sParameter.maxVolatilityAccumulator,
  );
}

export function updateReference(
  activeId: number,
  vParameter: vParameters,
  sParameter: sParameters,
  currentTimestamp: number,
) {
  const elapsed = currentTimestamp - Number(vParameter.lastUpdateTimestamp);

  if (elapsed >= sParameter.filterPeriod) {
    vParameter.indexReference = activeId;
    if (elapsed < sParameter.decayPeriod) {
      const decayedVolatilityReference = Math.floor(
        (vParameter.volatilityAccumulator * sParameter.reductionFactor) /
          BASIS_POINT_MAX,
      );
      vParameter.volatilityReference = decayedVolatilityReference;
    } else {
      vParameter.volatilityReference = 0;
    }
  }
}
