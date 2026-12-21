import { BidAskParameters, LiquidityStrategyParameterBuilder } from ".";
import { SCALE_OFFSET } from "../../../constants";
import { getQPriceBaseFactor, getQPriceFromId } from "../../math";
import {
  getAmountInBinsAskSide,
  getAmountInBinsBidSide,
  toAmountIntoBins,
} from "../rebalancePosition";
import { pow } from "../../u64xu64_math";

function findMinY0(amountY: bigint, minDeltaId: number, maxDeltaId: number) {
  const binCount = maxDeltaId - minDeltaId + 1;
  const totalWeight = (binCount * (binCount + 1)) / 2;
  return amountY / BigInt(totalWeight);
}

function findBaseDeltaY(
  amountY: bigint,
  minDeltaId: number,
  maxDeltaId: number,
) {
  // min_delta_id = -m1, max_delta_id = -m2
  //
  // active_id - m2 = y0 + delta_y * m2
  // active_id - (m2 + 1) = y0 + delta_y * (m2-1)
  // ...
  // active_id - m1 = y0 + delta_y * m1
  //
  // sum(amounts) = y0 * (m1-m2+1) + delta_y * (m1 * (m1+1)/2 - m2 * (m2-1)/2)
  // ** default formula is, set y0 = -delta_y * m2, but we don't want last bin amount is 0
  // set y0 = -delta_y * (m2 - 1)
  // sum(amounts) = -delta_y * (m2 - 1) * (m1-m2+1) + delta_y * (m1 * (m1+1)/2 - m2 * (m2-1)/2)
  // A = (-m2 + 1) * (m1-m2+1) + (m1 * (m1+1)/2 - m2 * (m2-1)/2)
  // delta_y = sum(amounts) / A
  if (minDeltaId > maxDeltaId || amountY <= 0n) {
    return 0n;
  }
  if (minDeltaId === maxDeltaId) {
    return amountY;
  }
  const m1 = -minDeltaId;
  const m2 = -maxDeltaId;
  // A = b + (c - d)
  // b = (-m2 + 1) * (m1-m2+1)
  // c = m1 * (m1+1)/2
  // d =  m2 * (m2-1)/2
  const b = (-m2 + 1) * (m1 - m2 + 1);
  const c = (m1 * (m1 + 1)) / 2;
  const d = (m2 * (m2 - 1)) / 2;
  const a = b + (c - d);
  return amountY / BigInt(a);
}

function findY0AndDeltaY(
  amountY: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  activeId: number,
): BidAskParameters {
  if (minDeltaId > maxDeltaId || amountY === 0n) {
    return {
      base: 0n,
      delta: 0n,
    };
  }

  let baseDeltaY = findBaseDeltaY(amountY, minDeltaId, maxDeltaId);
  const y0 = -baseDeltaY * BigInt(-maxDeltaId - 1);

  while (true) {
    const amountInBins = getAmountInBinsBidSide(
      activeId,
      minDeltaId,
      maxDeltaId,
      baseDeltaY,
      y0,
    );

    const totalAmountY = amountInBins.reduce((acc, { amountY }) => {
      return acc + amountY;
    }, 0n);

    if (totalAmountY > amountY) {
      baseDeltaY = baseDeltaY - 1n;
    } else {
      return {
        base: y0,
        delta: baseDeltaY,
      };
    }
  }
}

function findMinX0(
  amountX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  activeId: number,
  binStep: number,
) {
  const minBinId = activeId + minDeltaId;
  const maxBinId = activeId + maxDeltaId;

  let totalWeight = 0n;

  for (let binId = minBinId; binId <= maxBinId; binId++) {
    const binDelta = binId - minBinId + 1;
    const binPrice = getQPriceFromId(binId, binStep);
    const weight = BigInt(binDelta) * binPrice;
    totalWeight = totalWeight + weight;
  }

  return (amountX << BigInt(SCALE_OFFSET)) / totalWeight;
}

export function findBaseDeltaX(
  amountX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  binStep: number,
  activeId: number,
) {
  if (minDeltaId > maxDeltaId || amountX <= 0n) {
    return 0n;
  }

  // min_delta_id = m1, max_delta_id = m2
  // p(m) = (1+b)^-(active_id + m)
  //
  // amount(m1)   = (x0 + m1 * delta_x)     * p(m1)
  // amount(m1+1) = (x0 + (m1 + 1) * delta_x) * p(m1+1)
  // ...
  // amount(m2)   = (x0 + m2 * delta_x)     * p(m2)
  //
  // sum(amounts) = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2))
  //             = x0 * S + delta_x * C
  // where S = p(m1)+..+p(m2), C = m1 * p(m1) + ... + m2 * p(m2)
  //
  // the base bin (m = m1) must be non-zero, so set x0 = (-m1 + 1) * delta_x:
  // sum(amounts) = (-m1 + 1) * delta_x * S + delta_x * C
  //             = delta_x * (C - m1 * S + S)
  //             = delta_x * (C - B + S), where B = m1 * S
  // delta_x = sum(amounts) / (C - B + S)
  const m1 = minDeltaId;
  const m2 = maxDeltaId;

  let b = 0n; // B = m1 * (p(m1)+..+p(m2))
  let c = 0n; // C = m1 * p(m1) + ... + m2 * p(m2)
  let s = 0n; // S = p(m1)+..+p(m2)

  const base = getQPriceBaseFactor(binStep);
  const maxBinId = activeId + maxDeltaId;
  let inverseBasePrice = pow(base, -maxBinId);

  for (let m = m2; m >= m1; m--) {
    const pm = inverseBasePrice;

    b = b + BigInt(m1) * pm;
    c = c + BigInt(m) * pm;
    s = s + pm;

    inverseBasePrice = (inverseBasePrice * base) >> BigInt(SCALE_OFFSET);
  }

  return (amountX << BigInt(SCALE_OFFSET)) / (c - b + s);
}

function findX0AndDeltaX(
  amountX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  binStep: number,
  activeId: number,
) {
  if (minDeltaId > maxDeltaId || amountX <= 0n || amountX === 0n) {
    return {
      base: 0n,
      delta: 0n,
    };
  }

  let baseDeltaX = findBaseDeltaX(
    amountX,
    minDeltaId,
    maxDeltaId,
    binStep,
    activeId,
  );

  let maxProbe = 100;

  while (true) {
    if (maxProbe < 0) {
      throw new Error(
        "Something wrong: Unable to find suitable x0 and delta_x within probe limit",
      );
    }

    const x0 = BigInt(-minDeltaId + 1) * baseDeltaX;

    const amountInBins = getAmountInBinsAskSide(
      activeId,
      binStep,
      minDeltaId,
      maxDeltaId,
      baseDeltaX,
      x0,
    );

    const totalAmountX = amountInBins.reduce((acc, { amountX }) => {
      return acc + amountX;
    }, 0n);

    if (totalAmountX > amountX) {
      baseDeltaX = baseDeltaX - 1n;
      maxProbe--;
    } else {
      return {
        base: x0,
        delta: baseDeltaX,
      };
    }
  }
}

export class BidAskStrategyParameterBuilder implements LiquidityStrategyParameterBuilder {
  findXParameters(
    amountX: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    binStep: number,
    activeId: number,
  ): BidAskParameters {
    return findX0AndDeltaX(amountX, minDeltaId, maxDeltaId, binStep, activeId);
  }

  findYParameters(
    amountY: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    activeId: number,
  ): BidAskParameters {
    return findY0AndDeltaY(amountY, minDeltaId, maxDeltaId, activeId);
  }

  suggestBalancedXParametersFromY(
    activeId: number,
    binStep: number,
    favorXInActiveBin: boolean,
    minDeltaId: number,
    maxDeltaId: number,
    amountY: bigint,
  ): BidAskParameters & { amountX: bigint } {
    // Ask bins are m = s..M, n = M - s + 1, s = max(min_delta_id, favor_x ? 0 : 1)
    // Quote value of bin m = x0 + m * delta_x
    // set x0 = (1 - s) * delta_x so the quote value of bin m is delta_x * (m - s + 1)
    // Total quote = delta_x * (1 + 2 + ... + n) = delta_x * n * (n + 1) / 2
    // delta_x = total_quote / (n * (n + 1) / 2)

    const askStartDeltaId = Math.max(minDeltaId, favorXInActiveBin ? 0 : 1);
    const askBinCount = maxDeltaId - askStartDeltaId + 1;

    if (askBinCount <= 0) {
      return { base: 0n, delta: 0n, amountX: 0n };
    }

    const deltaX = amountY / BigInt((askBinCount * (askBinCount + 1)) / 2);

    const x0 = BigInt(1 - askStartDeltaId) * deltaX;

    const totalAmountX = toAmountIntoBins(
      activeId,
      minDeltaId,
      maxDeltaId,
      deltaX,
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
      delta: deltaX,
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
    // set y0 = -delta_y * m2
    // sum(amounts) = -delta_y * m2 * (m1-m2+1) + delta_y * (m1 * (m1+1)/2 - m2 * (m2-1)/2)
    // A = -m2 * (m1-m2+1) + (m1 * (m1+1)/2 - m2 * (m2-1)/2)
    // delta_y = sum(amounts) / A

    // Total quote = sum(amounts) = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2))
    // delta_y = sum(amounts) / A

    // extra sub 1 to ensure no zero amount
    const m1 = -minDeltaId - 1;
    const m2 = -maxDeltaId;

    const a1 = -m2 * (m1 - m2 + 1);
    const a2 = (m1 * (m1 + 1)) / 2;
    const a3 = (m2 * (m2 - 1)) / 2;

    const a = a1 + (a2 - a3);

    const deltaY = amountXInQuoteValue / BigInt(a);
    const y0 = -deltaY * BigInt(m2) + deltaY; // add the subtracted deltaY back to y0

    const amountY = toAmountIntoBins(
      activeId,
      minDeltaId,
      maxDeltaId,
      0n,
      deltaY,
      0n,
      y0,
      binStep,
      favorXInActiveBin,
    ).reduce((acc, bin) => {
      return acc + bin.amountY;
    }, 0n);

    return {
      base: y0,
      delta: deltaY,
      amountY,
    };
  }
}
