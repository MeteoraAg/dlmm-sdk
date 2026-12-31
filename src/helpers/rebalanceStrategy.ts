import { BASIS_POINT_MAX, DEFAULT_ADDRESS } from "../constants";
import {
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
} from "../math/liquidityStrategy";
import { PositionData, StrategyType } from "../types";
import {
  RebalanceWithDeposit,
  RebalanceWithWithdraw,
} from "./rebalancePosition";

export interface RebalanceDepositWithdrawParameters {
  shouldClaimFee: boolean;
  shouldClaimReward: boolean;
  deposits: RebalanceWithDeposit[];
  withdraws: RebalanceWithWithdraw[];
}

export interface RebalanceStrategyBuilder {
  buildRebalanceStrategyParameters(): RebalanceDepositWithdrawParameters;
}

export const MAX_BPS = BASIS_POINT_MAX;

export function capBps(bps: number) {
  return bps < 0 ? 0 : bps > MAX_BPS ? MAX_BPS : bps;
}

export class BalancedStrategyBuilder implements RebalanceStrategyBuilder {
  constructor(
    public activeId: number,
    public binStep: number,
    public positionData: PositionData,
    public topUpAmountX: bigint,
    public topUpAmountY: bigint,
    public xWithdrawBps: number,
    public yWithdrawBps: number,
    public strategy: StrategyType,
    public favorXIfImbalance: boolean = false,
    public favorXInActiveBin: boolean = false,
  ) {}

  // Rebalance to active bin by withdrawing all liquidities and redeposit portion of withdrawn liquidity, together with topup amount
  buildRebalanceStrategyParameters(): RebalanceDepositWithdrawParameters {
    const xWithdrawBps = capBps(this.xWithdrawBps);
    const yWithdrawBps = capBps(this.yWithdrawBps);

    let totalXAmountOut = BigInt(this.positionData.totalXAmount);
    let totalYAmountOut = BigInt(this.positionData.totalYAmount);

    const shouldClaimFee =
      this.positionData.feeOwner === DEFAULT_ADDRESS ||
      this.positionData.feeOwner === this.positionData.owner;

    if (shouldClaimFee) {
      totalXAmountOut = totalXAmountOut + BigInt(this.positionData.feeX);
      totalYAmountOut = totalYAmountOut + BigInt(this.positionData.feeY);
    }

    const redepositAmountX =
      (totalXAmountOut * BigInt(MAX_BPS - xWithdrawBps)) / BigInt(MAX_BPS);
    const redepositAmountY =
      (totalYAmountOut * BigInt(MAX_BPS - yWithdrawBps)) / BigInt(MAX_BPS);

    const depositAmountX = this.topUpAmountX + redepositAmountX;
    const depositAmountY = this.topUpAmountY + redepositAmountY;

    const width =
      this.positionData.upperBinId - this.positionData.lowerBinId + 1;
    const binPerSide = Math.floor(width / 2);
    const rem = width % 2;

    let binPerAsk = binPerSide;
    let binPerBid = binPerSide;

    if (rem == 0) {
      if (this.favorXIfImbalance) {
        binPerBid -= 1;
      } else {
        binPerAsk -= 1;
      }
    }

    const minDeltaId = -binPerBid;
    const maxDeltaId = binPerAsk;

    const strategyParameters = buildLiquidityStrategyParameters(
      depositAmountX,
      depositAmountY,
      minDeltaId,
      maxDeltaId,
      this.binStep,
      this.favorXInActiveBin,
      this.activeId,
      getLiquidityStrategyParameterBuilder(this.strategy),
    );

    const depositParam: RebalanceWithDeposit = {
      minDeltaId,
      maxDeltaId,
      x0: strategyParameters.x0,
      y0: strategyParameters.y0,
      deltaX: strategyParameters.deltaX,
      deltaY: strategyParameters.deltaY,
      favorXInActiveBin: this.favorXInActiveBin,
    };

    const withdrawParam: RebalanceWithWithdraw = {
      minBinId: this.positionData.lowerBinId,
      maxBinId: this.positionData.upperBinId,
      bps: MAX_BPS,
    };

    return {
      shouldClaimFee,
      shouldClaimReward: true,
      deposits: [depositParam],
      withdraws: [withdrawParam],
    };
  }
}
