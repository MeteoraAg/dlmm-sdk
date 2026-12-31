import Decimal from "decimal.js";
import { Address } from "@solana/kit";
import { BASIS_POINT_MAX, MAX_EXTRA_BIN_ARRAYS } from "../constants";
import { type DLMM } from "../dlmm";
import { DlmmSdkError } from "../errors";
import {
  findNextBinArrayWithLiquidity,
  getBinArrayLowerUpperBinId,
  getBinFromBinArray,
  isBinIdWithinBinArray,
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

export function swapQuoteExactOut(
  dlmm: DLMM,
  outAmount: bigint,
  swapForY: boolean,
  allowedSlippage: number,
  binArrays: BinArrayAccount[],
  maxExtraBinArrays: number = 0,
): SwapQuoteExactOut {
  const currentTimestamp = Number(dlmm.clock.unixTimestamp);

  const [inMint, outMint] = swapForY
    ? [dlmm.tokenX.mint, dlmm.tokenY.mint]
    : [dlmm.tokenY.mint, dlmm.tokenX.mint];

  let outAmountLeft = calculateTransferFeeIncludedAmount(
    outAmount,
    outMint,
    dlmm.clock.epoch,
  ).amount;

  if (maxExtraBinArrays < 0 || maxExtraBinArrays > MAX_EXTRA_BIN_ARRAYS) {
    throw new DlmmSdkError(
      "INVALID_MAX_EXTRA_BIN_ARRAYS",
      `maxExtraBinArrays must be a value between 0 and ${MAX_EXTRA_BIN_ARRAYS}`,
    );
  }

  let vParameterClone = Object.assign({}, dlmm.lbPair.vParameters);
  let activeId = dlmm.lbPair.activeId;

  const binStep = dlmm.lbPair.binStep;
  const sParameters = dlmm.lbPair.parameters;

  const supportLimitOrder = isSupportLimitOrder(dlmm.lbPair);
  const feeOnInput = getFeeMode(dlmm.lbPair, swapForY).feeOnInput;

  updateReference(activeId, vParameterClone, sParameters, currentTimestamp);

  let startBinId: number | null = null;
  let binArraysForSwap = new Map();
  let actualInAmount: bigint = 0n;
  let feeAmount: bigint = 0n;
  let protocolFeeAmount: bigint = 0n;

  while (outAmountLeft !== 0n) {
    let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
      swapForY,
      activeId,
      dlmm.lbPair,
      dlmm.binArrayBitmapExtension?.account ?? null,
      binArrays,
    );

    if (binArrayAccountToSwap == null) {
      throw new DlmmSdkError(
        "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
        "Insufficient liquidity in binArrays",
      );
    }

    binArraysForSwap.set(binArrayAccountToSwap.publicKey, true);

    if (isBinIdWithinBinArray(activeId, binArrayAccountToSwap.account.index)) {
      const bin = getBinFromBinArray(activeId, binArrayAccountToSwap.account);

      const maxOutAmount = getBinMaxAmountOut(bin, swapForY, supportLimitOrder);

      if (maxOutAmount !== 0n) {
        updateVolatilityAccumulator(vParameterClone, sParameters, activeId);

        const { amountIn, amountOut, fee, protocolFee } =
          swapExactOutQuoteAtBin(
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
    }

    if (outAmountLeft !== 0n) {
      if (swapForY) {
        activeId = activeId - 1;
      } else {
        activeId = activeId + 1;
      }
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

  if (maxExtraBinArrays > 0 && maxExtraBinArrays <= MAX_EXTRA_BIN_ARRAYS) {
    const extraBinArrays: Array<Address> = new Array<Address>();

    while (extraBinArrays.length < maxExtraBinArrays) {
      let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
        swapForY,
        activeId,
        dlmm.lbPair,
        dlmm.binArrayBitmapExtension?.account ?? null,
        binArrays,
      );

      if (binArrayAccountToSwap == null) {
        break;
      }

      const binArrayAccountToSwapExisted = binArraysForSwap.has(
        binArrayAccountToSwap.publicKey,
      );

      if (binArrayAccountToSwapExisted) {
        if (swapForY) {
          activeId = activeId - 1;
        } else {
          activeId = activeId + 1;
        }
      } else {
        extraBinArrays.push(binArrayAccountToSwap.publicKey);
        const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
          binArrayAccountToSwap.account.index,
        );

        if (swapForY) {
          activeId = lowerBinId - 1;
        } else {
          activeId = upperBinId + 1;
        }
      }
    }

    // save to binArraysForSwap result
    extraBinArrays.forEach((binArrayPubkey) => {
      binArraysForSwap.set(binArrayPubkey, true);
    });
  }

  const binArraysPubkey = Array.from(binArraysForSwap.keys());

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
  const currentTimestamp = Number(dlmm.clock.unixTimestamp);

  if (maxExtraBinArrays < 0 || maxExtraBinArrays > MAX_EXTRA_BIN_ARRAYS) {
    throw new DlmmSdkError(
      "INVALID_MAX_EXTRA_BIN_ARRAYS",
      `maxExtraBinArrays must be a value between 0 and ${MAX_EXTRA_BIN_ARRAYS}`,
    );
  }

  const [inMint, outMint] = swapForY
    ? [dlmm.tokenX.mint, dlmm.tokenY.mint]
    : [dlmm.tokenY.mint, dlmm.tokenX.mint];

  let transferFeeExcludedAmountIn = calculateTransferFeeExcludedAmount(
    inAmount,
    inMint,
    dlmm.clock.epoch,
  ).amount;

  let inAmountLeft = transferFeeExcludedAmountIn;

  let vParameterClone = Object.assign({}, dlmm.lbPair.vParameters);
  let activeId = dlmm.lbPair.activeId;

  const binStep = dlmm.lbPair.binStep;
  const sParameters = dlmm.lbPair.parameters;
  const supportLimitOrder = isSupportLimitOrder(dlmm.lbPair);
  const feeOnInput = getFeeMode(dlmm.lbPair, swapForY).feeOnInput;

  updateReference(activeId, vParameterClone, sParameters, currentTimestamp);

  let startBin: Bin | null = null;
  let binArraysForSwap = new Map();
  let totalOutAmount: bigint = 0n;
  let feeAmount: bigint = 0n;
  let protocolFeeAmount: bigint = 0n;
  let lastFilledActiveBinId = activeId;

  while (inAmountLeft !== 0n) {
    let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
      swapForY,
      activeId,
      dlmm.lbPair,
      dlmm.binArrayBitmapExtension?.account ?? null,
      binArrays,
    );

    if (binArrayAccountToSwap == null) {
      if (isPartialFill) {
        break;
      } else {
        throw new DlmmSdkError(
          "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
          "Insufficient liquidity in binArrays for swapQuote",
        );
      }
    }

    binArraysForSwap.set(binArrayAccountToSwap.publicKey, true);

    if (isBinIdWithinBinArray(activeId, binArrayAccountToSwap.account.index)) {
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
    }

    if (inAmountLeft !== 0n) {
      if (swapForY) {
        activeId = activeId - 1;
      } else {
        activeId = activeId + 1;
      }
    }
  }

  if (!startBin) {
    // The pool insufficient liquidity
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

  const outAmountWithoutSlippage = getAmountOut(
    startBin,
    actualInAmount -
      computeFeeFromAmount(
        binStep,
        sParameters,
        vParameterClone,
        actualInAmount,
      ),
    swapForY,
  );

  const priceImpact = new Decimal(totalOutAmount.toString())
    .sub(new Decimal(outAmountWithoutSlippage.toString()))
    .div(new Decimal(outAmountWithoutSlippage.toString()))
    .mul(new Decimal(100))
    .abs();

  const endPrice = getPriceOfBinByBinId(
    lastFilledActiveBinId,
    dlmm.lbPair.binStep,
  );

  if (maxExtraBinArrays > 0 && maxExtraBinArrays <= MAX_EXTRA_BIN_ARRAYS) {
    const extraBinArrays: Array<Address> = new Array<Address>();

    while (extraBinArrays.length < maxExtraBinArrays) {
      let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
        swapForY,
        activeId,
        dlmm.lbPair,
        dlmm.binArrayBitmapExtension?.account ?? null,
        binArrays,
      );

      if (binArrayAccountToSwap == null) {
        break;
      }

      const binArrayAccountToSwapExisted = binArraysForSwap.has(
        binArrayAccountToSwap.publicKey,
      );

      if (binArrayAccountToSwapExisted) {
        if (swapForY) {
          activeId = activeId - 1;
        } else {
          activeId = activeId + 1;
        }
      } else {
        extraBinArrays.push(binArrayAccountToSwap.publicKey);
        const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
          binArrayAccountToSwap.account.index,
        );

        if (swapForY) {
          activeId = lowerBinId - 1;
        } else {
          activeId = upperBinId + 1;
        }
      }
    }

    // save to binArraysForSwap result
    extraBinArrays.forEach((binArrayPubkey) => {
      binArraysForSwap.set(binArrayPubkey, true);
    });
  }

  const binArraysPubkey = Array.from(binArraysForSwap.keys());
  const transferFeeExcludedAmountOut = calculateTransferFeeExcludedAmount(
    totalOutAmount,
    outMint,
    dlmm.clock.epoch,
  ).amount;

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
