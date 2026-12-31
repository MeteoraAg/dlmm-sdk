import Decimal from "decimal.js";
import { BidAskParameters, LiquidityStrategyParameterBuilder } from ".";
import { SCALE_OFFSET } from "../../../constants";
import { getQPriceBaseFactor, getQPriceFromId } from "../../math";
import { getPriceOfBinByBinId } from "../../weight";
import { getAmountInBinsAskSide, toAmountIntoBins } from "../rebalancePosition";

function findY0(amountY: bigint, minDeltaId: number, maxDeltaId: number) {
  if (minDeltaId > maxDeltaId || amountY <= 0n || amountY === 0n) {
    return 0n;
  }

  // min_delta_id = -m1, max_delta_id = -m2
  //
  // active_id - m2 = y0 + delta_y * m2
  // active_id - (m2 + 1) = y0 + delta_y * (m2-1)
  // ...
  // active_id - m1 = y0 + delta_y * m1
  //
  // sum(amounts) = y0 * (m1-m2+1) + delta_y * (m1 * (m1+1)/2 - m2 * (m2-1)/2)
  // set delta_y = 0
  // sum(amounts) = y0 * (m1-m2+1)
  // A = (m1-m2+1)
  // y0 = sum(amounts) / A

  const m1 = -minDeltaId;
  const m2 = -maxDeltaId;

  const delta = m1 - m2 + 1;
  return amountY / BigInt(delta);
}

function findBaseX0(
  amountX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  binStep: number,
  activeId: number,
) {
  // min_delta_id = m1, max_delta_id = m2
  // pm = (1+b)^-(active_id + m)
  //
  // active_id + m1 = (x0 + m1 * delta_x) * p(m1)
  // active_id + m1 + 1 = (x0 + (m1 + 1) * delta_x) * p(m1+1)
  // ...
  // active_id + m2 =  (x0 + m2 * delta_x) * p(m2)
  //
  // sum(amounts) = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2))
  // set delta_x = 0

  // sum(amounts) = x0 * (p(m1)+..+p(m2))
  // B = p(m1)+..+p(m2)
  // x0 = sum(amounts) / B

  let totalWeight = 0n;

  const minBinId = activeId + minDeltaId;
  const maxBinId = activeId + maxDeltaId;

  let baseFactor = getQPriceBaseFactor(binStep);
  let basePrice = getQPriceFromId(-maxBinId, binStep);

  for (let binId = minBinId; binId <= maxBinId; binId++) {
    totalWeight = totalWeight + basePrice;
    basePrice = (basePrice * baseFactor) >> BigInt(SCALE_OFFSET);
  }

  return (amountX << BigInt(SCALE_OFFSET)) / totalWeight;
}

function findX0(
  amountX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  binStep: number,
  activeId: number,
) {
  if (minDeltaId > maxDeltaId || amountX <= 0n || amountX === 0n) {
    return 0n;
  }
  const fits = (x0: bigint) =>
    getAmountInBinsAskSide(
      activeId,
      binStep,
      minDeltaId,
      maxDeltaId,
      0n,
      x0,
    ).reduce((acc, bin) => acc + bin.amountX, 0n) <= amountX;

  let x0 = findBaseX0(amountX, minDeltaId, maxDeltaId, binStep, activeId);
  while (x0 > 0n && !fits(x0)) {
    x0 = x0 - 1n;
  }

  // Every bin rounds down, so at a high price the largest x0 that fits can be far above the estimate
  let step = 1n;
  while (fits(x0 + step)) {
    step = step * 2n;
  }
  while (step > 0n) {
    if (fits(x0 + step)) {
      x0 = x0 + step;
    }
    step = step / 2n;
  }

  return x0;
}

export class SpotStrategyParameterBuilder implements LiquidityStrategyParameterBuilder {
  findXParameters(
    amountX: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    binStep: number,
    activeId: number,
  ): BidAskParameters {
    return {
      base: findX0(amountX, minDeltaId, maxDeltaId, binStep, activeId),
      delta: 0n,
    };
  }

  findYParameters(
    amountY: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    _activeId: number,
  ): BidAskParameters {
    return {
      base: findY0(amountY, minDeltaId, maxDeltaId),
      delta: 0n,
    };
  }

  suggestBalancedXParametersFromY(
    activeId: number,
    binStep: number,
    favorXInActiveBin: boolean,
    minDeltaId: number,
    maxDeltaId: number,
    amountY: bigint,
  ): BidAskParameters & { amountX: bigint } {
    // pm = (1+b)^-(active_id + m)
    //
    // sum(amounts) = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2))
    // set delta_x = 0
    // Total quote = x0 * ask_bin_count = total_amount_y
    // x0 = total_amount_y / ask_bin_count

    const askStartDeltaId = Math.max(minDeltaId, favorXInActiveBin ? 0 : 1);
    const askBinCount = maxDeltaId - askStartDeltaId + 1;

    if (askBinCount <= 0) {
      return { base: 0n, delta: 0n, amountX: 0n };
    }

    const x0 = amountY / BigInt(askBinCount);

    const totalAmountX = toAmountIntoBins(
      activeId,
      minDeltaId,
      maxDeltaId,
      0n,
      0n,
      x0,
      0n,
      binStep,
      favorXInActiveBin,
    ).reduce((acc, bin) => {
      return acc + bin.amountX;
    }, 0n);

    return {
      base: x0,
      delta: 0n,
      amountX: totalAmountX,
    };
  }

  suggestBalancedYParametersFromX(
    activeId: number,
    binStep: number,
    favorXInActiveBin: boolean,
    minDeltaId: number,
    maxDeltaId: number,
    amountXInQuoteValue: bigint,
  ): BidAskParameters & { amountY: bigint } {
    // sum(amounts) = y0 * (m1-m2+1) + delta_y * (m1 * (m1+1)/2 - m2 * (m2-1)/2)
    // set delta_y = 0
    // sum(amounts) = y0 * (m1-m2+1)
    //
    // pm = (1+b)^(active_id + m)
    //
    // Total quote = sum(amounts) = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2))
    // y0 = sum(amounts) / (m1-m2+1)

    const y0 = amountXInQuoteValue / BigInt(maxDeltaId - minDeltaId + 1);

    const amountY = toAmountIntoBins(
      activeId,
      minDeltaId,
      maxDeltaId,
      0n,
      0n,
      0n,
      y0,
      binStep,
      favorXInActiveBin,
    ).reduce((acc, bin) => {
      return acc + bin.amountY;
    }, 0n);

    return {
      base: y0,
      delta: 0n,
      amountY,
    };
  }
}
