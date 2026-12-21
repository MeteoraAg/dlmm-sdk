import { BASIS_POINT_MAX } from "../../../constants";
import {
  RebalanceWithDeposit,
  RebalanceWithWithdraw,
} from "../rebalancePosition";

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
