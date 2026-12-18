import { BidAskParameters, LiquidityStrategyParameterBuilder } from ".";
import { SCALE_OFFSET } from "../../../constants";
import { getQPriceBaseFactor, getQPriceFromId } from "../../math";
import {
  getAmountInBinsAskSide,
  getAmountInBinsBidSide,
  toAmountIntoBins,
} from "../rebalancePosition";
import { getPriceOfBinByBinId } from "../../weight";
import Decimal from "decimal.js";

function findBaseY0(amountY: bigint, minDeltaId: number, maxDeltaId: number) {
  // min_delta_id = -m1, max_delta_id = -m2
  //
  // active_id - m2 = y0 + delta_y * m2
  // active_id - (m2 + 1) = y0 + delta_y * (m2-1)
  // ...
  // active_id - m1 = y0 + delta_y * m1
  //
  // sum(amounts) = y0 * (m1-m2+1) + delta_y * (m1 * (m1+1)/2 - m2 * (m2-1)/2)
  // set delta_y = -y0 / m1
  // sum(amounts) = y0 * (m1-m2+1) - y0 * (m1 * (m1+1)/2 - m2 * (m2-1)/2) / m1
  // A = (m1-m2+1) - (m1 * (m1+1)/2 - m2 * (m2-1)/2) / m1
  // y0 = sum(amounts) / A
  if (minDeltaId > maxDeltaId || amountY <= 0n) {
    return 0n;
  }

  if (minDeltaId === maxDeltaId) {
    return amountY;
  }

  const m1 = -minDeltaId;
  const m2 = -maxDeltaId;

  // A = b - (c - d) / m1
  // b = (m1-m2+1)
  // c = m1 * (m1+1)/2
  // d =  m2 * (m2-1)/2

  // seems like if we set delta_y = -y0 / (m1 + 1) the amount will be closer to desired amount
  const b = m1 - m2 + 1;
  const c = (m1 * (m1 + 1)) / 2;
  const d = (m2 * (m2 - 1)) / 2;

  const a = b - Math.trunc((c - d) / (m1 + 1));
  return amountY / BigInt(a);
}

function findY0AndDeltaY(
  amountY: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  activeId: number
): BidAskParameters {
  if (minDeltaId > maxDeltaId || amountY === 0n) {
    return {
      base: 0n,
      delta: 0n,
    };
  }

  let baseY0 = findBaseY0(amountY, minDeltaId, maxDeltaId);

  while (true) {
    const deltaY = -baseY0 / BigInt(-minDeltaId + 1);

    const amountInBins = getAmountInBinsBidSide(
      activeId,
      minDeltaId,
      maxDeltaId,
      deltaY,
      baseY0
    );

    const totalAmountY = amountInBins.reduce((acc, { amountY }) => {
      return acc + amountY;
    }, 0n);

    if (totalAmountY > amountY) {
      baseY0 = baseY0 - 1n;
    } else {
      return {
        base: baseY0,
        delta: deltaY,
      };
    }
  }
}

function findBaseX0(
  amountX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  binStep: number,
  activeId: number
) {
  if (minDeltaId > maxDeltaId || amountX <= 0n) {
    return 0n;
  }

  // min_delta_id = m1, max_delta_id = m2
  // pm = (1+b)^-(active_id + m)
  //
  // active_id + m1 = (x0 + m1 * delta_x) * p(m1)
  // active_id + m1 + 1 = (x0 + (m1 + 1) * delta_x) * p(m1+1)
  // ...
  // active_id + m2 =  (x0 + m2 * delta_x) * p(m2)
  //
  // sum(amounts) = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2))
  // set delta_x = -x0 / m2

  // sum(amounts) = x0 * (p(m1)+..+p(m2)) - x0 * (m1 * p(m1) + ... + m2 * p(m2)) / m2
  // A = (p(m1)+..+p(m2)) - (m1 * p(m1) + ... + m2 * p(m2)) / m2
  // B = (p(m1)+..+p(m2))
  // C = (m1 * p(m1) + ... + m2 * p(m2)) / m2
  // x0 = sum(amounts) / (B-C)

  let b = 0n;
  let c = 0n;
  let m1 = minDeltaId;
  let m2 = maxDeltaId;

  for (let m = m1; m <= m2; m++) {
    const binId = activeId + m;

    const pm = getQPriceFromId(-binId, binStep);
    b = b + pm;

    if (m2 !== 0 && m1 !== m2) {
      c = c + (BigInt(m) * pm) / BigInt(m2);
    }
  }

  return (amountX << BigInt(SCALE_OFFSET)) / (b - c);
}

function findX0AndDeltaX(
  amountX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  binStep: number,
  activeId: number
) {
  if (minDeltaId > maxDeltaId || amountX <= 0n || amountX === 0n) {
    return {
      base: 0n,
      delta: 0n,
    };
  }

  let baseX0 = findBaseX0(amountX, minDeltaId, maxDeltaId, binStep, activeId);
  const deltaX =
    maxDeltaId === 0 || minDeltaId === maxDeltaId
      ? 0n
      : -baseX0 / BigInt(maxDeltaId);

  while (true) {
    const amountInBins = getAmountInBinsAskSide(
      activeId,
      binStep,
      minDeltaId,
      maxDeltaId,
      deltaX,
      baseX0
    );

    const totalAmountX = amountInBins.reduce((acc, { amountX }) => {
      return acc + amountX;
    }, 0n);

    if (totalAmountX > amountX) {
      baseX0 = baseX0 - 1n;
    } else {
      return {
        base: baseX0,
        delta: deltaX,
      };
    }
  }
}

export class CurveStrategyParameterBuilder
  implements LiquidityStrategyParameterBuilder
{
  findXParameters(
    amountX: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    binStep: number,
    activeId: number
  ): BidAskParameters {
    return findX0AndDeltaX(amountX, minDeltaId, maxDeltaId, binStep, activeId);
  }

  findYParameters(
    amountY: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    activeId: number
  ): BidAskParameters {
    return findY0AndDeltaY(amountY, minDeltaId, maxDeltaId, activeId);
  }

  suggestBalancedXParametersFromY(
    activeId: number,
    binStep: number,
    favorXInActiveBin: boolean,
    minDeltaId: number,
    maxDeltaId: number,
    amountY: bigint
  ): BidAskParameters & { amountX: bigint } {
    // p(m) = (1+b)^-(active_id + m)
    // Ask bins are m = s..M, n = M - s + 1, s = max(min_delta_id, favor_x ? 0 : 1)
    // Quote value of bin m = x0 + m * delta_x
    //
    // set delta_x = -x0 / M so the last ask bin is zero
    // Total quote = x0 * (n - n * (s + M) / (2 * M)) = x0 * n * (M - s) / (2 * M)
    // x0 = total_amount_y * 2 * M / (n * (M - s))
    // n = 1: x0 = total_amount_y, delta_x = 0

    const askStartDeltaId = Math.max(minDeltaId, favorXInActiveBin ? 0 : 1);
    const askBinCount = maxDeltaId - askStartDeltaId + 1;

    if (askBinCount <= 0) {
      return { base: 0n, delta: 0n, amountX: 0n };
    }

    const x0 =
      askBinCount === 1
        ? amountY
        : (amountY * 2n * BigInt(maxDeltaId)) /
          (BigInt(askBinCount) * BigInt(maxDeltaId - askStartDeltaId));
    const deltaX = askBinCount === 1 ? 0n : -x0 / BigInt(maxDeltaId);

    const totalAmountX = toAmountIntoBins(
      activeId,
      minDeltaId,
      maxDeltaId,
      deltaX,
      0n,
      x0,
      0n,
      binStep,
      favorXInActiveBin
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
    amountXInQuoteValue: bigint
  ): BidAskParameters & { amountY: bigint } {
    // sum(amounts) = y0 * (m1-m2+1) + delta_y * (m1 * (m1+1)/2 - m2 * (m2-1)/2)
    // set delta_y = -y0 / m1
    // sum(amounts) = y0 * (m1-m2+1) - y0 * (m1 * (m1+1)/2 - m2 * (m2-1)/2) / m1
    // A = (m1-m2+1) - (m1 * (m1+1)/2 - m2 * (m2-1)/2) / m1
    // y0 = sum(amounts) / A
    //
    // pm = (1+b)(active_id + m)
    //
    // Total quote = sum(amounts) = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2))
    // y0 = x0 * (p(m1)+..+p(m2)) + delta_x * (m1 * p(m1) + ... + m2 * p(m2)) / A

    const m1 = -minDeltaId;
    const m2 = -maxDeltaId;

    const a1 = m1 - m2 + 1;
    const a2 = (m1 * (m1 + 1)) / 2;
    const a3 = (m2 * (m2 - 1)) / 2;

    const a = Math.trunc((m1 - (a3 - a2)) / m1);

    const y0 = amountXInQuoteValue / BigInt(a);
    const deltaY = -y0 / BigInt(m1);

    const amountY = toAmountIntoBins(
      activeId,
      minDeltaId,
      maxDeltaId,
      0n,
      deltaY,
      0n,
      y0,
      binStep,
      favorXInActiveBin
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
