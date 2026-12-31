import { SCALE_OFFSET, U64_MAX } from "../constants";
import { Bin, sParameters, vParameters } from "../types";
import {
  getExcludedFeeAmount,
  getIncludedFeeAmount,
  getTotalFee,
  splitFee,
} from "./fee";
import { mulShr, Rounding, shlDiv } from "./utils";

export function getAmountIn(
  amountOut: bigint,
  price: bigint,
  swapForY: Boolean,
  rounding: Rounding,
): bigint {
  if (swapForY) {
    return shlDiv(amountOut, price, SCALE_OFFSET, rounding);
  } else {
    return mulShr(amountOut, price, SCALE_OFFSET, rounding);
  }
}

export function getAmountOut(bin: Bin, inAmount: bigint, swapForY: boolean) {
  return swapForY
    ? mulShr(inAmount, bin.price, SCALE_OFFSET, Rounding.Down)
    : shlDiv(inAmount, bin.price, SCALE_OFFSET, Rounding.Down);
}

function getExcludedFeeAmountIn(
  bin: Bin,
  includedFeeOutAmount: bigint,
  swapForY: boolean,
): bigint {
  const mmAmount = swapForY ? bin.amountY : bin.amountX;

  const { openOrderAmount, processedOrderRemainingAmount } =
    getLimitOrderAmountsBySwapDirection(bin, swapForY);

  let remainingOutAmount = includedFeeOutAmount;
  let totalAmountIn = 0n;

  let exactOutAmount =
    remainingOutAmount < mmAmount ? remainingOutAmount : mmAmount;
  let amountIn = getAmountIn(exactOutAmount, bin.price, swapForY, Rounding.Up);

  remainingOutAmount = remainingOutAmount - exactOutAmount;
  totalAmountIn = totalAmountIn + amountIn;

  if (remainingOutAmount > 0n) {
    exactOutAmount =
      remainingOutAmount < processedOrderRemainingAmount
        ? remainingOutAmount
        : processedOrderRemainingAmount;
    amountIn = getAmountIn(exactOutAmount, bin.price, swapForY, Rounding.Up);
    remainingOutAmount = remainingOutAmount - exactOutAmount;
    totalAmountIn = totalAmountIn + amountIn;

    if (remainingOutAmount > 0n) {
      exactOutAmount =
        remainingOutAmount < openOrderAmount
          ? remainingOutAmount
          : openOrderAmount;
      amountIn = getAmountIn(exactOutAmount, bin.price, swapForY, Rounding.Up);
      totalAmountIn = totalAmountIn + amountIn;
    }
  }

  return totalAmountIn;
}

export function swapExactOutQuoteAtBin(
  bin: Bin,
  binStep: number,
  sParameter: sParameters,
  vParameter: vParameters,
  outAmount: bigint,
  swapForY: boolean,
  supportLimitOrder: boolean,
  feeOnInput: boolean,
): {
  amountIn: bigint;
  amountOut: bigint;
  fee: bigint;
  protocolFee: bigint;
} {
  const tradeFeeNumerator = getTotalFee(binStep, sParameter, vParameter);

  let includedFeeAmountOut = outAmount;

  if (!feeOnInput) {
    const { includedFeeAmount } = getIncludedFeeAmount(
      outAmount,
      tradeFeeNumerator,
    );

    includedFeeAmountOut = includedFeeAmount;
  }

  const maxAmountOut = getBinMaxAmountOut(bin, swapForY, supportLimitOrder);

  if (includedFeeAmountOut >= maxAmountOut) {
    return swapExactInQuoteAtBin(
      bin,
      binStep,
      sParameter,
      vParameter,
      U64_MAX,
      swapForY,
      supportLimitOrder,
      feeOnInput,
    );
  } else {
    const excludedFeeAmountIn = getExcludedFeeAmountIn(
      bin,
      includedFeeAmountOut,
      swapForY,
    );

    let includedFeeAmountIn = excludedFeeAmountIn;

    if (feeOnInput) {
      const { includedFeeAmount } = getIncludedFeeAmount(
        excludedFeeAmountIn,
        tradeFeeNumerator,
      );

      includedFeeAmountIn = includedFeeAmount;
    }

    let {
      amountIn,
      amountOut: quotedAmountOut,
      fee,
      protocolFee,
    } = swapExactInQuoteAtBin(
      bin,
      binStep,
      sParameter,
      vParameter,
      includedFeeAmountIn,
      swapForY,
      supportLimitOrder,
      feeOnInput,
    );

    const delta = quotedAmountOut - outAmount;
    if (!feeOnInput && delta > 0n) {
      protocolFee = protocolFee + delta;
    }

    return {
      amountIn,
      amountOut: outAmount,
      fee,
      protocolFee,
    };
  }
}

function calculateExactInFillAmount(
  bin: Bin,
  amount: bigint,
  maxAmountOut: bigint,
  swapForY: boolean,
): {
  amountIn: bigint;
  amountLeft: bigint;
  outAmount: bigint;
} {
  const maxAmountIn = getAmountIn(
    maxAmountOut,
    bin.price,
    swapForY,
    Rounding.Up,
  );
  if (amount >= maxAmountIn) {
    return {
      amountIn: maxAmountIn,
      amountLeft: amount - maxAmountIn,
      outAmount: maxAmountOut,
    };
  } else {
    const outAmount = getAmountOut(bin, amount, swapForY);
    return {
      amountIn: amount,
      amountLeft: 0n,
      outAmount,
    };
  }
}

function getLimitOrderAmountsBySwapDirection(bin: Bin, swapForY: boolean) {
  const isAskSide = Boolean(bin.limitOrderAskSide);
  if ((swapForY && !isAskSide) || (!swapForY && isAskSide)) {
    return {
      openOrderAmount: bin.openOrderAmount,
      processedOrderRemainingAmount: bin.processedOrderRemainingAmount,
    };
  }

  return {
    openOrderAmount: 0n,
    processedOrderRemainingAmount: 0n,
  };
}

function getExactInFillAmountResult(
  bin: Bin,
  amountIn: bigint,
  swapForY: boolean,
  supportLimitOrder: boolean,
): {
  amountIn: bigint;
  amountLeft: bigint;
  outAmount: bigint;
  mmAmountIn: bigint;
  mmAmountOut: bigint;
} {
  const mmAmount = swapForY ? bin.amountY : bin.amountX;
  const mmFillInResult = calculateExactInFillAmount(
    bin,
    amountIn,
    mmAmount,
    swapForY,
  );

  if (!supportLimitOrder) {
    return {
      amountIn: mmFillInResult.amountIn,
      amountLeft: mmFillInResult.amountLeft,
      outAmount: mmFillInResult.outAmount,
      mmAmountIn: mmFillInResult.amountIn,
      mmAmountOut: mmFillInResult.outAmount,
    };
  }

  const amountLeftAfterMM = mmFillInResult.amountLeft;

  let processedOrderAmountIn = 0n;
  let processedOrderAmountOut = 0n;
  let openOrderAmountIn = 0n;
  let openOrderAmountOut = 0n;

  if (amountLeftAfterMM !== 0n) {
    const { openOrderAmount, processedOrderRemainingAmount } =
      getLimitOrderAmountsBySwapDirection(bin, swapForY);

    const remainingOrderFillInResult = calculateExactInFillAmount(
      bin,
      amountLeftAfterMM,
      processedOrderRemainingAmount,
      swapForY,
    );

    processedOrderAmountIn = remainingOrderFillInResult.amountIn;
    processedOrderAmountOut = remainingOrderFillInResult.outAmount;

    if (remainingOrderFillInResult.amountLeft !== 0n) {
      const openOrderFillInResult = calculateExactInFillAmount(
        bin,
        remainingOrderFillInResult.amountLeft,
        openOrderAmount,
        swapForY,
      );

      openOrderAmountIn = openOrderFillInResult.amountIn;
      openOrderAmountOut = openOrderFillInResult.outAmount;
    }
  }

  const totalAmountIn =
    mmFillInResult.amountIn + processedOrderAmountIn + openOrderAmountIn;
  const totalAmountOut =
    mmFillInResult.outAmount + processedOrderAmountOut + openOrderAmountOut;

  return {
    amountIn: totalAmountIn,
    amountLeft: amountIn - totalAmountIn,
    outAmount: totalAmountOut,
    mmAmountIn: mmFillInResult.amountIn,
    mmAmountOut: mmFillInResult.outAmount,
  };
}

export function swapExactInQuoteAtBin(
  bin: Bin,
  binStep: number,
  sParameter: sParameters,
  vParameter: vParameters,
  inAmount: bigint,
  swapForY: boolean,
  supportLimitOrder: boolean,
  feeOnInput: boolean,
): {
  amountIn: bigint;
  amountOut: bigint;
  fee: bigint;
  protocolFee: bigint;
} {
  let tradingFee = 0n;
  let excludedFeeAmountIn = inAmount;

  const tradeFeeNumerator = getTotalFee(binStep, sParameter, vParameter);

  if (feeOnInput) {
    const { excludedFeeAmount: amount, fee } = getExcludedFeeAmount(
      inAmount,
      tradeFeeNumerator,
    );
    tradingFee = fee;
    excludedFeeAmountIn = amount;
  }

  const fillAmountResult = getExactInFillAmountResult(
    bin,
    excludedFeeAmountIn,
    swapForY,
    supportLimitOrder,
  );

  const amountLeft = fillAmountResult.amountLeft;
  const outAmount = fillAmountResult.outAmount;

  let includedFeeAmountIn = inAmount;

  if (amountLeft !== 0n) {
    excludedFeeAmountIn = excludedFeeAmountIn - amountLeft;

    if (feeOnInput) {
      const { includedFeeAmount: amount, fee } = getIncludedFeeAmount(
        excludedFeeAmountIn,
        tradeFeeNumerator,
      );

      tradingFee = fee;
      includedFeeAmountIn = amount;
    } else {
      includedFeeAmountIn = excludedFeeAmountIn;
    }
  }

  let excludedFeeAmountOut = outAmount;

  if (!feeOnInput) {
    const { excludedFeeAmount: amount, fee } = getExcludedFeeAmount(
      outAmount,
      tradeFeeNumerator,
    );
    tradingFee = fee;
    excludedFeeAmountOut = amount;
  }

  const { fee, protocolFee } = splitFee(
    tradingFee,
    sParameter.protocolShare,
    fillAmountResult.mmAmountIn,
    fillAmountResult.amountIn,
    fillAmountResult.outAmount > fillAmountResult.mmAmountOut,
  );

  return {
    amountIn: includedFeeAmountIn,
    amountOut: excludedFeeAmountOut,
    fee,
    protocolFee,
  };
}

export function getLimitOrderLiquidity(
  bin: Bin,
  supportLimitOrder: boolean,
): {
  orderAmountX: bigint;
  orderAmountY: bigint;
} {
  if (!supportLimitOrder) {
    return {
      orderAmountX: 0n,
      orderAmountY: 0n,
    };
  }

  const totalOrderAmount =
    bin.openOrderAmount + bin.processedOrderRemainingAmount;

  const isAskSide = Boolean(bin.limitOrderAskSide);

  if (isAskSide) {
    return {
      orderAmountX: totalOrderAmount,
      orderAmountY: 0n,
    };
  } else {
    return {
      orderAmountX: 0n,
      orderAmountY: totalOrderAmount,
    };
  }
}

export function getBinMaxAmountOut(
  bin: Bin,
  swapForY: boolean,
  supportLimitOrder: boolean,
): bigint {
  const { orderAmountX, orderAmountY } = getLimitOrderLiquidity(
    bin,
    supportLimitOrder,
  );

  const totalAmount = swapForY
    ? bin.amountY + orderAmountY
    : bin.amountX + orderAmountX;

  return totalAmount;
}
