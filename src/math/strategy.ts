import { type Mint } from "@solana-program/token-2022";
import { type Account } from "@solana/kit";
import { StrategyType as ProgramStrategyTypeEnum } from "../generated";
import {
  Clock,
  ProgramStrategyParameter,
  StrategyParameters,
  StrategyType,
} from "../types";
import {
  autoFillXByWeight,
  autoFillYByWeight,
  toAmountAskSide,
  toAmountBidSide,
  toAmountBothSide,
} from "./weightToAmounts";

const DEFAULT_MAX_WEIGHT = 2000;
const DEFAULT_MIN_WEIGHT = 200;

function toWeightSpotBalanced(
  minBinId: number,
  maxBinId: number,
): {
  binId: number;
  weight: number;
}[] {
  let distributions = [];
  for (let i = minBinId; i <= maxBinId; i++) {
    distributions.push({
      binId: i,
      weight: 1,
    });
  }
  return distributions;
}

function toWeightDescendingOrder(
  minBinId: number,
  maxBinId: number,
): {
  binId: number;
  weight: number;
}[] {
  let distributions = [];
  for (let i = minBinId; i <= maxBinId; i++) {
    distributions.push({
      binId: i,
      weight: maxBinId - i + 1,
    });
  }
  return distributions;
}

function toWeightAscendingOrder(
  minBinId: number,
  maxBinId: number,
): {
  binId: number;
  weight: number;
}[] {
  let distributions = [];
  for (let i = minBinId; i <= maxBinId; i++) {
    distributions.push({
      binId: i,
      weight: i - minBinId + 1,
    });
  }
  return distributions;
}

function toWeightCurve(
  minBinId: number,
  maxBinId: number,
  activeId: number,
): {
  binId: number;
  weight: number;
}[] {
  if (activeId < minBinId || activeId > maxBinId) {
    throw "Invalid strategy params";
  }
  let maxWeight = DEFAULT_MAX_WEIGHT;
  let minWeight = DEFAULT_MIN_WEIGHT;

  let diffWeight = maxWeight - minWeight;
  let diffMinWeight =
    activeId > minBinId ? Math.floor(diffWeight / (activeId - minBinId)) : 0;
  let diffMaxWeight =
    maxBinId > activeId ? Math.floor(diffWeight / (maxBinId - activeId)) : 0;

  let distributions = [];
  for (let i = minBinId; i <= maxBinId; i++) {
    if (i < activeId) {
      distributions.push({
        binId: i,
        weight: maxWeight - (activeId - i) * diffMinWeight,
      });
    } else if (i > activeId) {
      distributions.push({
        binId: i,
        weight: maxWeight - (i - activeId) * diffMaxWeight,
      });
    } else {
      distributions.push({
        binId: i,
        weight: maxWeight,
      });
    }
  }
  return distributions;
}

function toWeightBidAsk(
  minBinId: number,
  maxBinId: number,
  activeId: number,
): {
  binId: number;
  weight: number;
}[] {
  if (activeId < minBinId || activeId > maxBinId) {
    throw "Invalid strategy params";
  }
  let maxWeight = DEFAULT_MAX_WEIGHT;
  let minWeight = DEFAULT_MIN_WEIGHT;

  let diffWeight = maxWeight - minWeight;
  let diffMinWeight =
    activeId > minBinId ? Math.floor(diffWeight / (activeId - minBinId)) : 0;
  let diffMaxWeight =
    maxBinId > activeId ? Math.floor(diffWeight / (maxBinId - activeId)) : 0;

  let distributions = [];
  for (let i = minBinId; i <= maxBinId; i++) {
    if (i < activeId) {
      distributions.push({
        binId: i,
        weight: minWeight + (activeId - i) * diffMinWeight,
      });
    } else if (i > activeId) {
      distributions.push({
        binId: i,
        weight: minWeight + (i - activeId) * diffMaxWeight,
      });
    } else {
      distributions.push({
        binId: i,
        weight: minWeight,
      });
    }
  }
  return distributions;
}

/**
 * Given a strategy type and amounts of X and Y, returns the distribution of liquidity.
 * @param activeId The bin id of the active bin.
 * @param binStep The step size of each bin.
 * @param minBinId The min bin id.
 * @param maxBinId The max bin id.
 * @param amountX The amount of X token to deposit.
 * @param amountY The amount of Y token to deposit.
 * @param amountXInActiveBin The amount of X token in the active bin.
 * @param amountYInActiveBin The amount of Y token in the active bin.
 * @param strategyType The strategy type.
 * @param mintX The mint info of X token. Get from DLMM instance.
 * @param mintY The mint info of Y token. Get from DLMM instance.
 * @param clock The clock info. Get from DLMM instance.
 * @param singleSidedX Whether the strategy parameters favour the ask side. Must match the value passed to `toStrategyParameters`.
 * @returns The distribution of liquidity.
 */
export function toAmountsBothSideByStrategy(
  activeId: number,
  binStep: number,
  minBinId: number,
  maxBinId: number,
  amountX: bigint,
  amountY: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  strategyType: StrategyType,
  mintX: Account<Mint>,
  mintY: Account<Mint>,
  clock: Clock,
  singleSidedX = false,
): {
  binId: number;
  amountX: bigint;
  amountY: bigint;
}[] {
  const isSingleSideX = singleSidedX;
  switch (strategyType) {
    case StrategyType.Spot: {
      if (activeId < minBinId || activeId > maxBinId) {
        const weights = toWeightSpotBalanced(minBinId, maxBinId);
        return toAmountBothSide(
          activeId,
          binStep,
          amountX,
          amountY,
          amountXInActiveBin,
          amountYInActiveBin,
          weights,
          mintX,
          mintY,
          clock,
        );
      }
      const amountsInBin = [];
      if (!isSingleSideX) {
        if (minBinId <= activeId) {
          const weights = toWeightSpotBalanced(minBinId, activeId);
          const amounts = toAmountBidSide(
            activeId,
            amountY,
            weights,
            mintY,
            clock,
          );

          for (let bin of amounts) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: 0n,
              amountY: bin.amount,
            });
          }
        }
        if (activeId < maxBinId) {
          const weights = toWeightSpotBalanced(activeId + 1, maxBinId);
          const amounts = toAmountAskSide(
            activeId,
            binStep,
            amountX,
            weights,
            mintX,
            clock,
          );
          for (let bin of amounts) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: bin.amount,
              amountY: 0n,
            });
          }
        }
      } else {
        if (minBinId < activeId) {
          const weights = toWeightSpotBalanced(minBinId, activeId - 1);
          const amountsIntoBidSide = toAmountBidSide(
            activeId,
            amountY,
            weights,
            mintY,
            clock,
          );
          for (let bin of amountsIntoBidSide) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: 0n,
              amountY: bin.amount,
            });
          }
        }
        if (activeId <= maxBinId) {
          const weights = toWeightSpotBalanced(activeId, maxBinId);
          const amountsIntoAskSide = toAmountAskSide(
            activeId,
            binStep,
            amountX,
            weights,
            mintX,
            clock,
          );
          for (let bin of amountsIntoAskSide) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: bin.amount,
              amountY: 0n,
            });
          }
        }
      }
      return amountsInBin;
    }
    case StrategyType.Curve: {
      // ask side
      if (activeId < minBinId) {
        let weights = toWeightDescendingOrder(minBinId, maxBinId);
        return toAmountBothSide(
          activeId,
          binStep,
          amountX,
          amountY,
          amountXInActiveBin,
          amountYInActiveBin,
          weights,
          mintX,
          mintY,
          clock,
        );
      }
      // bid side
      if (activeId > maxBinId) {
        const weights = toWeightAscendingOrder(minBinId, maxBinId);
        return toAmountBothSide(
          activeId,
          binStep,
          amountX,
          amountY,
          amountXInActiveBin,
          amountYInActiveBin,
          weights,
          mintX,
          mintY,
          clock,
        );
      }
      const amountsInBin = [];
      if (!isSingleSideX) {
        if (minBinId <= activeId) {
          const weights = toWeightAscendingOrder(minBinId, activeId);
          const amounts = toAmountBidSide(
            activeId,
            amountY,
            weights,
            mintY,
            clock,
          );

          for (let bin of amounts) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: 0n,
              amountY: bin.amount,
            });
          }
        }
        if (activeId < maxBinId) {
          const weights = toWeightDescendingOrder(activeId + 1, maxBinId);
          const amounts = toAmountAskSide(
            activeId,
            binStep,
            amountX,
            weights,
            mintX,
            clock,
          );
          for (let bin of amounts) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: bin.amount,
              amountY: 0n,
            });
          }
        }
      } else {
        if (minBinId < activeId) {
          const weights = toWeightAscendingOrder(minBinId, activeId - 1);
          const amountsIntoBidSide = toAmountBidSide(
            activeId,
            amountY,
            weights,
            mintY,
            clock,
          );
          for (let bin of amountsIntoBidSide) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: 0n,
              amountY: bin.amount,
            });
          }
        }
        if (activeId <= maxBinId) {
          const weights = toWeightDescendingOrder(activeId, maxBinId);
          const amountsIntoAskSide = toAmountAskSide(
            activeId,
            binStep,
            amountX,
            weights,
            mintX,
            clock,
          );
          for (let bin of amountsIntoAskSide) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: bin.amount,
              amountY: 0n,
            });
          }
        }
      }
      return amountsInBin;
    }
    case StrategyType.BidAsk: {
      // ask side
      if (activeId < minBinId) {
        const weights = toWeightAscendingOrder(minBinId, maxBinId);
        return toAmountBothSide(
          activeId,
          binStep,
          amountX,
          amountY,
          amountXInActiveBin,
          amountYInActiveBin,
          weights,
          mintX,
          mintY,
          clock,
        );
      }
      // bid side
      if (activeId > maxBinId) {
        const weights = toWeightDescendingOrder(minBinId, maxBinId);
        return toAmountBothSide(
          activeId,
          binStep,
          amountX,
          amountY,
          amountXInActiveBin,
          amountYInActiveBin,
          weights,
          mintX,
          mintY,
          clock,
        );
      }
      const amountsInBin = [];
      if (!isSingleSideX) {
        if (minBinId <= activeId) {
          const weights = toWeightDescendingOrder(minBinId, activeId);
          const amounts = toAmountBidSide(
            activeId,
            amountY,
            weights,
            mintY,
            clock,
          );

          for (let bin of amounts) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: 0n,
              amountY: bin.amount,
            });
          }
        }
        if (activeId < maxBinId) {
          const weights = toWeightAscendingOrder(activeId + 1, maxBinId);
          const amounts = toAmountAskSide(
            activeId,
            binStep,
            amountX,
            weights,
            mintX,
            clock,
          );
          for (let bin of amounts) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: bin.amount,
              amountY: 0n,
            });
          }
        }
      } else {
        if (minBinId < activeId) {
          const weights = toWeightDescendingOrder(minBinId, activeId - 1);
          const amountsIntoBidSide = toAmountBidSide(
            activeId,
            amountY,
            weights,
            mintY,
            clock,
          );
          for (let bin of amountsIntoBidSide) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: 0n,
              amountY: bin.amount,
            });
          }
        }
        if (activeId <= maxBinId) {
          const weights = toWeightAscendingOrder(activeId, maxBinId);
          const amountsIntoAskSide = toAmountAskSide(
            activeId,
            binStep,
            amountX,
            weights,
            mintX,
            clock,
          );
          for (let bin of amountsIntoAskSide) {
            amountsInBin.push({
              binId: bin.binId,
              amountX: bin.amount,
              amountY: 0n,
            });
          }
        }
      }
      return amountsInBin;
    }
  }
}

// only apply for
export function autoFillYByStrategy(
  activeId: number,
  binStep: number,
  amountX: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  minBinId: number,
  maxBinId: number,
  strategyType: StrategyType,
): bigint {
  switch (strategyType) {
    case StrategyType.Spot: {
      let weights = toWeightSpotBalanced(minBinId, maxBinId);
      return autoFillYByWeight(
        activeId,
        binStep,
        amountX,
        amountXInActiveBin,
        amountYInActiveBin,
        weights,
      );
    }
    case StrategyType.Curve: {
      let weights = toWeightCurve(minBinId, maxBinId, activeId);
      return autoFillYByWeight(
        activeId,
        binStep,
        amountX,
        amountXInActiveBin,
        amountYInActiveBin,
        weights,
      );
    }
    case StrategyType.BidAsk: {
      let weights = toWeightBidAsk(minBinId, maxBinId, activeId);
      return autoFillYByWeight(
        activeId,
        binStep,
        amountX,
        amountXInActiveBin,
        amountYInActiveBin,
        weights,
      );
    }
  }
}

// only apply for balanced deposit
export function autoFillXByStrategy(
  activeId: number,
  binStep: number,
  amountY: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  minBinId: number,
  maxBinId: number,
  strategyType: StrategyType,
): bigint {
  switch (strategyType) {
    case StrategyType.Spot: {
      let weights = toWeightSpotBalanced(minBinId, maxBinId);
      return autoFillXByWeight(
        activeId,
        binStep,
        amountY,
        amountXInActiveBin,
        amountYInActiveBin,
        weights,
      );
    }
    case StrategyType.Curve: {
      let weights = toWeightCurve(minBinId, maxBinId, activeId);
      return autoFillXByWeight(
        activeId,
        binStep,
        amountY,
        amountXInActiveBin,
        amountYInActiveBin,
        weights,
      );
    }
    case StrategyType.BidAsk: {
      let weights = toWeightBidAsk(minBinId, maxBinId, activeId);
      return autoFillXByWeight(
        activeId,
        binStep,
        amountY,
        amountXInActiveBin,
        amountYInActiveBin,
        weights,
      );
    }
  }
}

export function toStrategyParameters({
  maxBinId,
  minBinId,
  strategyType,
  singleSidedX,
}: StrategyParameters): ProgramStrategyParameter {
  // Favor ask = 1
  const parameteres = new Uint8Array(64);
  const favorSide = singleSidedX ? 1 : 0;
  parameteres[0] = favorSide;

  switch (strategyType) {
    case StrategyType.Spot: {
      return {
        minBinId,
        maxBinId,
        strategyType: ProgramStrategyTypeEnum.SpotImBalanced,
        parameteres,
      };
    }
    case StrategyType.Curve: {
      return {
        minBinId,
        maxBinId,
        strategyType: ProgramStrategyTypeEnum.CurveImBalanced,
        parameteres,
      };
    }
    case StrategyType.BidAsk: {
      return {
        minBinId,
        maxBinId,
        strategyType: ProgramStrategyTypeEnum.BidAskImBalanced,
        parameteres,
      };
    }
  }
}
