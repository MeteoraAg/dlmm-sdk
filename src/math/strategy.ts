import { type Mint } from "@solana-program/token-2022";
import { type Account } from "@solana/kit";
import { StrategyType as ProgramStrategyTypeEnum } from "../generated";
import { range } from "../helpers/utils";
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

type Weight = { binId: number; weight: number };
type ToWeights = (minBinId: number, maxBinId: number) => Weight[];

function toWeightSpotBalanced(minBinId: number, maxBinId: number) {
  return range(minBinId, maxBinId, (binId) => ({ binId, weight: 1 }));
}

function toWeightDescendingOrder(minBinId: number, maxBinId: number) {
  return range(minBinId, maxBinId, (binId) => ({
    binId,
    weight: maxBinId - binId + 1,
  }));
}

function toWeightAscendingOrder(minBinId: number, maxBinId: number) {
  return range(minBinId, maxBinId, (binId) => ({
    binId,
    weight: binId - minBinId + 1,
  }));
}

/** The weight changes linearly from the active bin, by `direction` per step. */
function toWeightFromActiveBin(
  minBinId: number,
  maxBinId: number,
  activeId: number,
  activeWeight: number,
  direction: 1 | -1,
) {
  if (activeId < minBinId || activeId > maxBinId) {
    throw "Invalid strategy params";
  }
  const diffWeight = DEFAULT_MAX_WEIGHT - DEFAULT_MIN_WEIGHT;
  const diffMinWeight =
    activeId > minBinId ? Math.floor(diffWeight / (activeId - minBinId)) : 0;
  const diffMaxWeight =
    maxBinId > activeId ? Math.floor(diffWeight / (maxBinId - activeId)) : 0;

  return range(minBinId, maxBinId, (binId) => {
    const step = binId < activeId ? diffMinWeight : diffMaxWeight;
    return {
      binId,
      weight: activeWeight + direction * Math.abs(binId - activeId) * step,
    };
  });
}

function toWeightCurve(minBinId: number, maxBinId: number, activeId: number) {
  return toWeightFromActiveBin(
    minBinId,
    maxBinId,
    activeId,
    DEFAULT_MAX_WEIGHT,
    -1,
  );
}

function toWeightBidAsk(minBinId: number, maxBinId: number, activeId: number) {
  return toWeightFromActiveBin(
    minBinId,
    maxBinId,
    activeId,
    DEFAULT_MIN_WEIGHT,
    1,
  );
}

/** The amounts of both tokens a strategy puts in each bin, after transfer fees. */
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
  const distribute = (toBidWeights: ToWeights, toAskWeights: ToWeights) => {
    if (activeId < minBinId || activeId > maxBinId) {
      const toWeights = activeId < minBinId ? toAskWeights : toBidWeights;
      return toAmountBothSide(
        activeId,
        binStep,
        amountX,
        amountY,
        amountXInActiveBin,
        amountYInActiveBin,
        toWeights(minBinId, maxBinId),
        mintX,
        mintY,
        clock,
      );
    }

    // The active bin belongs to the bid side, or to the ask side when it is favoured
    const bidEndId = singleSidedX ? activeId - 1 : activeId;
    const askStartId = singleSidedX ? activeId : activeId + 1;
    const amountsInBin: {
      binId: number;
      amountX: bigint;
      amountY: bigint;
    }[] = [];

    if (minBinId <= bidEndId) {
      const weights = toBidWeights(minBinId, bidEndId);
      const amounts = toAmountBidSide(activeId, amountY, weights, mintY, clock);
      for (const { binId, amount } of amounts) {
        amountsInBin.push({ binId, amountX: 0n, amountY: amount });
      }
    }
    if (askStartId <= maxBinId) {
      const weights = toAskWeights(askStartId, maxBinId);
      const amounts = toAmountAskSide(
        activeId,
        binStep,
        amountX,
        weights,
        mintX,
        clock,
      );
      for (const { binId, amount } of amounts) {
        amountsInBin.push({ binId, amountX: amount, amountY: 0n });
      }
    }
    return amountsInBin;
  };

  switch (strategyType) {
    case StrategyType.Spot:
      return distribute(toWeightSpotBalanced, toWeightSpotBalanced);
    case StrategyType.Curve:
      return distribute(toWeightAscendingOrder, toWeightDescendingOrder);
    case StrategyType.BidAsk:
      return distribute(toWeightDescendingOrder, toWeightAscendingOrder);
  }
}

function getAutoFillWeights(
  strategyType: StrategyType,
  minBinId: number,
  maxBinId: number,
  activeId: number,
): Weight[] {
  switch (strategyType) {
    case StrategyType.Spot:
      return toWeightSpotBalanced(minBinId, maxBinId);
    case StrategyType.Curve:
      return toWeightCurve(minBinId, maxBinId, activeId);
    case StrategyType.BidAsk:
      return toWeightBidAsk(minBinId, maxBinId, activeId);
  }
}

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
  return autoFillYByWeight(
    activeId,
    binStep,
    amountX,
    amountXInActiveBin,
    amountYInActiveBin,
    getAutoFillWeights(strategyType, minBinId, maxBinId, activeId),
  );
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
  return autoFillXByWeight(
    activeId,
    binStep,
    amountY,
    amountXInActiveBin,
    amountYInActiveBin,
    getAutoFillWeights(strategyType, minBinId, maxBinId, activeId),
  );
}

const PROGRAM_STRATEGY_TYPES = {
  [StrategyType.Spot]: ProgramStrategyTypeEnum.SpotImBalanced,
  [StrategyType.Curve]: ProgramStrategyTypeEnum.CurveImBalanced,
  [StrategyType.BidAsk]: ProgramStrategyTypeEnum.BidAskImBalanced,
};

export function toStrategyParameters({
  maxBinId,
  minBinId,
  strategyType,
  singleSidedX,
}: StrategyParameters): ProgramStrategyParameter {
  // The first byte favours the ask side
  const parameteres = new Uint8Array(64);
  parameteres[0] = singleSidedX ? 1 : 0;

  return {
    minBinId,
    maxBinId,
    strategyType: PROGRAM_STRATEGY_TYPES[strategyType],
    parameteres,
  };
}
