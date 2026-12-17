import { StrategyType } from "../../../types";
import { BidAskStrategyParameterBuilder } from "./bidAsk";
import { CurveStrategyParameterBuilder } from "./curve";
import { SpotStrategyParameterBuilder } from "./spot";
import { RebalancePosition, toAmountIntoBins } from "../rebalancePosition";
import { getPriceOfBinByBinId } from "../../weight";
import Decimal from "decimal.js";

export interface LiquidityStrategyParameters {
  x0: bigint;
  y0: bigint;
  deltaX: bigint;
  deltaY: bigint;
}

export interface BidAskParameters {
  base: bigint;
  delta: bigint;
}

export interface LiquidityStrategyParameterBuilder {
  findXParameters(
    amountX: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    binStep: number,
    activeId: number
  ): BidAskParameters;
  findYParameters(
    amountY: bigint,
    minDeltaId: number,
    maxDeltaId: number,
    activeId: number
  ): BidAskParameters;
  suggestBalancedXParametersFromY(
    activeId: number,
    binStep: number,
    favorXInActiveBin: boolean,
    minDeltaId: number,
    maxDeltaId: number,
    amountY: bigint
  ): BidAskParameters & { amountX: bigint };
  suggestBalancedYParametersFromX(
    activeId: number,
    binStep: number,
    favorXInActiveBin: boolean,
    minDeltaId: number,
    maxDeltaId: number,
    amountXInQuoteValue: bigint
  ): BidAskParameters & { amountY: bigint };
}

export function getLiquidityStrategyParameterBuilder(
  strategyType: StrategyType
): LiquidityStrategyParameterBuilder {
  switch (strategyType) {
    case StrategyType.Spot:
      return new SpotStrategyParameterBuilder();
    case StrategyType.Curve:
      return new CurveStrategyParameterBuilder();
    case StrategyType.BidAsk:
      return new BidAskStrategyParameterBuilder();
    default:
      throw new Error("Strategy not supported");
  }
}

export function suggestBalancedXParametersFromY(
  y0: bigint,
  deltaY: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  activeId: number,
  binStep: number,
  favorXInActiveBin: boolean,
  builder: LiquidityStrategyParameterBuilder
) {
  const endDeltaIdBidSide = favorXInActiveBin ? -1 : 0;

  if (maxDeltaId <= endDeltaIdBidSide) {
    return {
      base: 0n,
      delta: 0n,
      amountX: 0n,
    };
  }

  const minYDeltaId = minDeltaId;
  const maxYDeltaId = endDeltaIdBidSide;

  const totalAmountY = toAmountIntoBins(
    activeId,
    minYDeltaId,
    maxYDeltaId,
    0n,
    deltaY,
    0n,
    y0,
    binStep,
    favorXInActiveBin
  ).reduce((acc, bin) => {
    return acc + bin.amountY;
  }, 0n);

  const minXDeltaId = maxYDeltaId + 1;
  const maxXDeltaId = maxDeltaId;

  return builder.suggestBalancedXParametersFromY(
    activeId,
    binStep,
    favorXInActiveBin,
    minXDeltaId,
    maxXDeltaId,
    totalAmountY
  );
}

export function getAutoFillAmountByRebalancedPosition(
  rebalancePosition: RebalancePosition,
  strategyType: StrategyType
): {
  amount: bigint;
  isBidSide: boolean;
} {
  let liquidityInBidSide = 0n;
  let liquidityInAskSide = 0n;

  const builder = getLiquidityStrategyParameterBuilder(strategyType);
  const { lbPair } = rebalancePosition;
  let favorXInActiveBin = false;

  let activeIdIndex = -1;

  for (const [
    idx,
    binData,
  ] of rebalancePosition.rebalancePositionBinData.entries()) {
    const liquidityBid = binData.amountY;
    const liquidityAsk = new Decimal(binData.price)
      .mul(new Decimal(binData.amountX.toString()))
      .floor()
      .toFixed();

    liquidityInBidSide = liquidityInBidSide + liquidityBid;
    liquidityInAskSide = liquidityInAskSide + BigInt(liquidityAsk);

    if (binData.binId == lbPair.activeId) {
      favorXInActiveBin = binData.amountX > binData.amountY;
      activeIdIndex = idx;
    }
  }

  if (liquidityInAskSide > liquidityInBidSide) {
    const minBinId = rebalancePosition.rebalancePositionBinData[0].binId;
    let maxBinId: number;

    if (activeIdIndex == -1) {
      maxBinId =
        rebalancePosition.rebalancePositionBinData[
          rebalancePosition.rebalancePositionBinData.length - 1
        ].binId;
    } else {
      maxBinId =
        rebalancePosition.rebalancePositionBinData[
          favorXInActiveBin ? activeIdIndex - 1 : activeIdIndex
        ].binId;
    }

    const minDeltaId = minBinId - lbPair.activeId;
    const maxDeltaId = maxBinId - lbPair.activeId;

    const { amountY } = builder.suggestBalancedYParametersFromX(
      lbPair.activeId,
      lbPair.binStep,
      favorXInActiveBin,
      minDeltaId,
      maxDeltaId,
      liquidityInAskSide
    );

    const [_, positionAmountY] = rebalancePosition.totalAmounts();

    return {
      amount: amountY - positionAmountY > 0n ? amountY - positionAmountY : 0n,
      isBidSide: true,
    };
  } else if (liquidityInAskSide < liquidityInBidSide) {
    const maxBinId =
      rebalancePosition.rebalancePositionBinData[
        rebalancePosition.rebalancePositionBinData.length - 1
      ].binId;

    let minBinId: number;
    if (activeIdIndex == -1) {
      minBinId = rebalancePosition.rebalancePositionBinData[0].binId;
    } else {
      minBinId =
        rebalancePosition.rebalancePositionBinData[
          favorXInActiveBin ? activeIdIndex - 1 : activeIdIndex
        ].binId;
    }

    const minDeltaId = minBinId - lbPair.activeId;
    const maxDeltaId = maxBinId - lbPair.activeId;

    const { amountX } = builder.suggestBalancedXParametersFromY(
      lbPair.activeId,
      lbPair.binStep,
      favorXInActiveBin,
      minDeltaId,
      maxDeltaId,
      liquidityInBidSide
    );

    const [positionAmountX] = rebalancePosition.totalAmounts();

    return {
      amount: amountX - positionAmountX > 0n ? amountX - positionAmountX : 0n,
      isBidSide: false,
    };
  } else {
    return {
      amount: 0n,
      isBidSide: false,
    };
  }
}

export function suggestBalancedYParametersFromX(
  x0: bigint,
  deltaX: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  activeId: number,
  binStep: number,
  favorXInActiveBin: boolean,
  builder: LiquidityStrategyParameterBuilder
) {
  const startDeltaIdAskSide = favorXInActiveBin ? 0 : 1;

  if (minDeltaId >= startDeltaIdAskSide) {
    return {
      base: 0n,
      delta: 0n,
      amountY: 0n,
    };
  }

  const minXDeltaId = startDeltaIdAskSide;
  const maxXDeltaId = maxDeltaId;

  const amountXInBins = toAmountIntoBins(
    activeId,
    minXDeltaId,
    maxXDeltaId,
    deltaX,
    0n,
    x0,
    0n,
    binStep,
    favorXInActiveBin
  );

  const totalAmountXInQuote = amountXInBins.reduce((acc, bin) => {
    const price = getPriceOfBinByBinId(bin.binId, binStep);
    return acc.add(price.mul(new Decimal(bin.amountX.toString())));
  }, new Decimal(0));

  const totalAmountXInQuoteBigInt = BigInt(
    totalAmountXInQuote.floor().toFixed()
  );

  const minYDeltaId = minDeltaId;
  const maxYDeltaId = startDeltaIdAskSide - 1;

  return builder.suggestBalancedYParametersFromX(
    activeId,
    binStep,
    favorXInActiveBin,
    minYDeltaId,
    maxYDeltaId,
    totalAmountXInQuoteBigInt
  );
}

export function buildLiquidityStrategyParameters(
  amountX: bigint,
  amountY: bigint,
  minDeltaId: number,
  maxDeltaId: number,
  binStep: number,
  favorXInActiveId: boolean,
  activeId: number,
  strategyParameterBuilder: LiquidityStrategyParameterBuilder
): LiquidityStrategyParameters {
  if (minDeltaId > maxDeltaId) {
    return {
      x0: 0n,
      y0: 0n,
      deltaX: 0n,
      deltaY: 0n,
    };
  }

  const depositOnlyY =
    maxDeltaId < 0 || (maxDeltaId === 0 && !favorXInActiveId);

  const depositOnlyX = minDeltaId > 0 || (minDeltaId === 0 && favorXInActiveId);

  if (depositOnlyY) {
    const { base, delta } = strategyParameterBuilder.findYParameters(
      amountY,
      minDeltaId,
      maxDeltaId,
      activeId
    );
    return {
      x0: 0n,
      deltaX: 0n,
      y0: base,
      deltaY: delta,
    };
  }

  if (depositOnlyX) {
    const { base, delta } = strategyParameterBuilder.findXParameters(
      amountX,
      minDeltaId,
      maxDeltaId,
      binStep,
      activeId
    );
    return {
      x0: base,
      deltaX: delta,
      y0: 0n,
      deltaY: 0n,
    };
  }

  const maxDeltaIdBidSide = favorXInActiveId ? -1 : 0;
  const minDeltaIdAskSide = favorXInActiveId ? 0 : 1;

  const { base: y0, delta: deltaY } = strategyParameterBuilder.findYParameters(
    amountY,
    minDeltaId,
    maxDeltaIdBidSide,
    activeId
  );

  const { base: x0, delta: deltaX } = strategyParameterBuilder.findXParameters(
    amountX,
    minDeltaIdAskSide,
    maxDeltaId,
    binStep,
    activeId
  );

  return {
    x0,
    deltaX,
    y0,
    deltaY,
  };
}
