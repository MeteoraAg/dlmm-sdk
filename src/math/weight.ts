import gaussian from "gaussian";
import { type Mint } from "@solana-program/token-2022";
import { type Account } from "@solana/kit";
import { Gaussian } from "gaussian";
import { BASIS_POINT_MAX } from "../constants";
import { BinAndAmount, Clock } from "../types";
import { getPriceOfBinByBinId } from "./price";
import {
  toAmountAskSide,
  toAmountBidSide,
  toAmountBothSide,
} from "./weightToAmounts";

// The mean is the active bin, or the closest bin when the range does not cover it
function buildGaussianFromBins(activeBin: number, binIds: number[]) {
  const smallestBin = Math.min(...binIds);
  const largestBin = Math.max(...binIds);

  let mean: number;
  if (binIds.includes(activeBin)) {
    mean = activeBin;
  } else if (activeBin < smallestBin) {
    mean = smallestBin;
  } else {
    mean = largestBin;
  }

  const TWO_STANDARD_DEVIATION = 4;
  const stdDev = (largestBin - smallestBin) / TWO_STANDARD_DEVIATION;
  const variance = Math.max(stdDev ** 2, 1);

  return gaussian(mean, variance);
}

/** The share of each bin, normalized to a total of 1 because the gaussian cannot cover all of it. */
function generateBinLiquidityAllocation(
  gaussian: Gaussian,
  binIds: number[],
  invert: boolean,
) {
  const allocations = binIds.map((bid) =>
    invert ? 1 / gaussian.pdf(bid) : gaussian.pdf(bid),
  );
  const totalAllocations = allocations.reduce((acc, v) => acc + v, 0);
  return allocations.map((a) => a / totalAllocations);
}

/** A distribution of one token. The bin at `remainderIndex` gets the BPS lost to rounding. */
function toOneSideDistribution(
  binIds: number[],
  allocations: number[],
  isX: boolean,
  remainderIndex: number,
): BinAndAmount[] {
  const bpsAllocations = allocations.map((allocation) =>
    Math.trunc(allocation * 10000),
  );
  const loss = 10000 - bpsAllocations.reduce((acc, v) => acc + v, 0);
  const distributions = binIds.map((binId, i) => ({
    binId,
    xAmountBpsOfTotal: isX ? bpsAllocations[i] : 0,
    yAmountBpsOfTotal: isX ? 0 : bpsAllocations[i],
  }));
  if (isX) {
    distributions[remainderIndex].xAmountBpsOfTotal += loss;
  } else {
    distributions[remainderIndex].yAmountBpsOfTotal += loss;
  }
  return distributions;
}

// Normalizes each token to its own side of the active bin, which counts half for each
function toTwoSideDistribution(
  activeBin: number,
  binIds: number[],
  allocations: number[],
): BinAndAmount[] {
  const [totalXAllocation, totalYAllocation] = allocations.reduce(
    ([xAcc, yAcc], allocation, idx) => {
      const binId = binIds[idx];
      if (binId > activeBin) {
        return [xAcc + allocation, yAcc];
      } else if (binId < activeBin) {
        return [xAcc, yAcc + allocation];
      } else {
        const half = allocation / 2;
        return [xAcc + half, yAcc + half];
      }
    },
    [0, 0],
  );
  const toBps = (allocation: number, total: number) =>
    Math.trunc((allocation * 10000) / total);

  return binIds.map((binId, i) => {
    if (binId > activeBin) {
      return {
        binId,
        xAmountBpsOfTotal: toBps(allocations[i], totalXAllocation),
        yAmountBpsOfTotal: 0,
      };
    }
    if (binId < activeBin) {
      return {
        binId,
        xAmountBpsOfTotal: 0,
        yAmountBpsOfTotal: toBps(allocations[i], totalYAllocation),
      };
    }
    const half = allocations[i] / 2;
    return {
      binId,
      xAmountBpsOfTotal: toBps(half, totalXAllocation),
      yAmountBpsOfTotal: toBps(half, totalYAllocation),
    };
  });
}

export function toWeightDistribution(
  amountX: bigint,
  amountY: bigint,
  distributions: BinAndAmount[],
  binStep: number,
): { binId: number; weight: number }[] {
  let totalQuote = 0n;
  const precision = 1_000_000_000_000;
  const quoteDistributions = distributions.map((bin) => {
    const price = BigInt(
      getPriceOfBinByBinId(bin.binId, binStep).mul(precision).floor().toFixed(),
    );
    const quoteValue =
      (amountX * BigInt(bin.xAmountBpsOfTotal) * price) /
      BigInt(BASIS_POINT_MAX) /
      BigInt(precision);
    const quoteAmount =
      quoteValue +
      (amountY * BigInt(bin.yAmountBpsOfTotal)) / BigInt(BASIS_POINT_MAX);
    totalQuote = totalQuote + quoteAmount;
    return {
      binId: bin.binId,
      quoteAmount,
    };
  });

  if (totalQuote === 0n) {
    return [];
  }

  const distributionWeights = quoteDistributions
    .map((bin) => {
      const weight = Math.floor(
        Number((bin.quoteAmount * 65535n) / totalQuote),
      );
      return {
        binId: bin.binId,
        weight,
      };
    })
    .filter((item) => item.weight > 0);

  return distributionWeights;
}

export function calculateSpotDistribution(
  activeBin: number,
  binIds: number[],
): BinAndAmount[] {
  if (!binIds.includes(activeBin)) {
    const dist = Math.trunc(10_000 / binIds.length);
    const loss = 10_000 % binIds.length;
    const isBidSide = binIds[0] < activeBin;

    const distributions = binIds.map((binId) => ({
      binId,
      xAmountBpsOfTotal: isBidSide ? 0 : dist,
      yAmountBpsOfTotal: isBidSide ? dist : 0,
    }));

    // The rounding loss goes to the bin furthest from the active bin
    if (isBidSide) {
      distributions[0].yAmountBpsOfTotal += loss;
    } else {
      distributions[binIds.length - 1].xAmountBpsOfTotal += loss;
    }

    return distributions;
  }

  const binYCount = binIds.filter((binId) => binId < activeBin).length;
  const binXCount = binIds.filter((binId) => binId > activeBin).length;

  const totalYBinCapacity = binYCount + 0.5;
  const totalXBinCapacity = binXCount + 0.5;

  const yBinBps = Math.trunc(10_000 / totalYBinCapacity);
  const yActiveBinBps = 10_000 - yBinBps * binYCount;

  const xBinBps = Math.trunc(10_000 / totalXBinCapacity);
  const xActiveBinBps = 10_000 - xBinBps * binXCount;

  return binIds.map((binId) => {
    if (binId < activeBin) {
      return { binId, xAmountBpsOfTotal: 0, yAmountBpsOfTotal: yBinBps };
    }
    if (binId > activeBin) {
      return { binId, xAmountBpsOfTotal: xBinBps, yAmountBpsOfTotal: 0 };
    }
    return {
      binId,
      xAmountBpsOfTotal: xActiveBinBps,
      yAmountBpsOfTotal: yActiveBinBps,
    };
  });
}

export function calculateBidAskDistribution(
  activeBin: number,
  binIds: number[],
): BinAndAmount[] {
  const rightOnly = activeBin < Math.min(...binIds);
  const leftOnly = activeBin > Math.max(...binIds);

  const gaussian = buildGaussianFromBins(activeBin, binIds);
  const allocations = generateBinLiquidityAllocation(gaussian, binIds, true);

  if (rightOnly) {
    return toOneSideDistribution(binIds, allocations, true, binIds.length - 1);
  }
  if (leftOnly) {
    return toOneSideDistribution(binIds, allocations, false, 0);
  }

  const distributions = toTwoSideDistribution(activeBin, binIds, allocations);
  const xPLoss =
    10000 - distributions.reduce((acc, bin) => acc + bin.xAmountBpsOfTotal, 0);
  const yPLoss =
    10000 - distributions.reduce((acc, bin) => acc + bin.yAmountBpsOfTotal, 0);

  if (yPLoss !== 0) {
    distributions[0].yAmountBpsOfTotal += yPLoss;
  }
  if (xPLoss !== 0) {
    distributions[distributions.length - 1].xAmountBpsOfTotal += xPLoss;
  }

  return distributions;
}

export function calculateNormalDistribution(
  activeBin: number,
  binIds: number[],
): BinAndAmount[] {
  const rightOnly = activeBin < Math.min(...binIds);
  const leftOnly = activeBin > Math.max(...binIds);

  const gaussian = buildGaussianFromBins(activeBin, binIds);
  const allocations = generateBinLiquidityAllocation(gaussian, binIds, false);

  // The rounding loss goes to the bin closest to the active bin
  if (rightOnly) {
    return toOneSideDistribution(binIds, allocations, true, 0);
  }
  if (leftOnly) {
    return toOneSideDistribution(binIds, allocations, false, binIds.length - 1);
  }

  // The active bin takes what the other bins of each side leave
  const distributions = toTwoSideDistribution(activeBin, binIds, allocations);
  const otherBins = distributions.filter((bin) => bin.binId !== activeBin);
  const xActiveBinBps = otherBins.reduce(
    (maxBps, bin) => maxBps - bin.xAmountBpsOfTotal,
    10_000,
  );
  const yActiveBinBps = otherBins.reduce(
    (maxBps, bin) => maxBps - bin.yAmountBpsOfTotal,
    10_000,
  );

  return distributions.map((bin) =>
    bin.binId === activeBin
      ? {
          binId: bin.binId,
          xAmountBpsOfTotal: xActiveBinBps,
          yAmountBpsOfTotal: yActiveBinBps,
        }
      : bin,
  );
}

/** The amount of token Y (`depositForY`) or token X in each bin of a weight distribution, after transfer fees. */
export function fromWeightDistributionToAmountOneSide(
  amount: bigint,
  distributions: { binId: number; weight: number }[],
  binStep: number,
  activeId: number,
  depositForY: boolean,
  mint: Account<Mint>,
  clock: Clock,
): { binId: number; amount: bigint }[] {
  if (depositForY) {
    return toAmountBidSide(activeId, amount, distributions, mint, clock);
  }
  return toAmountAskSide(activeId, binStep, amount, distributions, mint, clock);
}

/** The amounts of both tokens in each bin of a weight distribution, after transfer fees. */
export function fromWeightDistributionToAmount(
  amountX: bigint,
  amountY: bigint,
  distributions: { binId: number; weight: number }[],
  binStep: number,
  activeId: number,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  mintX: Account<Mint>,
  mintY: Account<Mint>,
  clock: Clock,
): { binId: number; amountX: bigint; amountY: bigint }[] {
  // Sorts the caller's array in place
  distributions.sort((n1, n2) => n1.binId - n2.binId);

  if (distributions.length == 0) {
    return [];
  }

  return toAmountBothSide(
    activeId,
    binStep,
    amountX,
    amountY,
    amountXInActiveBin,
    amountYInActiveBin,
    distributions,
    mintX,
    mintY,
    clock,
  );
}
