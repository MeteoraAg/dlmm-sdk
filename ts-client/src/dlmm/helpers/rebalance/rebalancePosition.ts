import {
  address,
  assertAccountsExist,
  containsBytes,
  fetchEncodedAccounts,
  type Address,
} from "@solana/kit";
import Decimal from "decimal.js";
import { DLMM } from "../..";
import {
  BASIS_POINT_MAX,
  DEFAULT_BIN_PER_POSITION,
  FEE_PRECISION,
  SCALE_OFFSET,
} from "../../constants";
import { getLbPairDecoder, LB_PAIR_DISCRIMINATOR } from "../../../generated";
import {
  Bin,
  ClockLayout,
  DlmmRpc,
  LbPair,
  POSITION_BIN_DATA_SIZE,
  PositionData,
  RebalanceAddLiquidityParam,
  RebalanceRemoveLiquidityParam,
  sParameters,
  vParameters,
} from "../../types";
import {
  binIdToBinArrayIndex,
  deriveBinArrayBitmapExtension,
  getBinArrayLowerUpperBinId,
  isOverflowDefaultBinArrayBitmap,
} from "../binArray";
import { getTotalFee } from "../fee";
import { getQPriceBaseFactor, getQPriceFromId } from "../math";
import { pow } from "../u64xu64_math";
import { getPriceOfBinByBinId } from "../weight";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);

export function buildBitFlagAndNegateStrategyParameters(
  x0: bigint,
  y0: bigint,
  deltaX: bigint,
  deltaY: bigint,
): {
  bitFlag: number;
  x0: bigint;
  y0: bigint;
  deltaX: bigint;
  deltaY: bigint;
} {
  let bitFlag = 0;

  if (x0 < 0n) {
    bitFlag |= 0b1;
    x0 = -x0;
  }

  if (y0 < 0n) {
    bitFlag |= 0b10;
    y0 = -y0;
  }

  if (deltaX < 0n) {
    bitFlag |= 0b100;
    deltaX = -deltaX;
  }

  if (deltaY < 0n) {
    bitFlag |= 0b1000;
    deltaY = -deltaY;
  }

  return {
    bitFlag,
    x0,
    y0,
    deltaX,
    deltaY,
  };
}

export interface AmountIntoBin {
  binId: number;
  amountX: bigint;
  amountY: bigint;
}

function toRebalancePositionBinData(
  positionData: PositionData,
): RebalancePositionBinData[] {
  return positionData.positionBinData.map(
    ({
      binId,
      price,
      pricePerToken,
      positionXAmount,
      positionYAmount,
      positionFeeXAmount,
      positionFeeYAmount,
      positionRewardAmount,
    }) => {
      return {
        binId,
        price,
        pricePerToken: pricePerToken,
        amountX: BigInt(positionXAmount),
        amountY: BigInt(positionYAmount),
        claimableRewardAmount: positionRewardAmount.map((amount) =>
          BigInt(amount),
        ),
        claimableFeeXAmount: BigInt(positionFeeXAmount),
        claimableFeeYAmount: BigInt(positionFeeYAmount),
      };
    },
  );
}

function getDepositBinIds(activeId: number, deposits: RebalanceWithDeposit[]) {
  const uniqueBinId = new Set<number>();

  for (const { minDeltaId, maxDeltaId } of deposits) {
    const minBinId = activeId + minDeltaId;
    const maxBinId = activeId + maxDeltaId;

    for (let binId = minBinId; binId <= maxBinId; binId++) {
      uniqueBinId.add(binId);
    }
  }

  const binIds = Array.from(uniqueBinId);
  binIds.sort((a, b) => a - b);

  return binIds;
}

function findMinMaxBinIdWithLiquidity(
  rebalancePositionBinData: RebalancePositionBinData[],
) {
  let minBinId = null;
  let maxBinId = null;

  for (const binData of rebalancePositionBinData) {
    if (
      binData.amountX === 0n &&
      binData.amountY === 0n &&
      binData.claimableFeeXAmount === 0n &&
      binData.claimableFeeYAmount === 0n &&
      binData.claimableRewardAmount.every((amount) => amount === 0n)
    ) {
      continue;
    }

    if (minBinId == null || binData.binId < minBinId) {
      minBinId = binData.binId;
    }

    if (maxBinId == null || binData.binId > maxBinId) {
      maxBinId = binData.binId;
    }
  }

  return [minBinId, maxBinId];
}

function onlyDepositToBidSide(maxDeltaId: number, favorXInActiveBin: boolean) {
  if (favorXInActiveBin) {
    return maxDeltaId < 0;
  }
  return maxDeltaId <= 0;
}

function onlyDepositToAskSide(minDeltaId: number, favorXInActiveBin: boolean) {
  if (favorXInActiveBin) {
    return minDeltaId >= 0;
  }
  return minDeltaId > 0;
}

export function getAmountInBinsBidSide(
  activeId: number,
  minDeltaId: number,
  maxDeltaId: number,
  deltaY: bigint,
  y0: bigint,
) {
  const amountInBins: AmountIntoBin[] = [];

  const minBinId = activeId + minDeltaId;
  const maxBinId = activeId + maxDeltaId;

  for (let binId = minBinId; binId <= maxBinId; binId++) {
    const deltaBin = activeId - binId;
    const totalDeltaY = deltaY * BigInt(deltaBin);
    const amountY = y0 + totalDeltaY;
    amountInBins.push({
      binId,
      amountX: 0n,
      amountY,
    });
  }

  return amountInBins;
}

export function getAmountInBinsAskSide(
  activeId: number,
  binStep: number,
  minDeltaId: number,
  maxDeltaId: number,
  deltaX: bigint,
  x0: bigint,
) {
  const binCount = maxDeltaId - minDeltaId + 1;

  const minBinId = activeId + minDeltaId;
  const maxBinId = activeId + maxDeltaId;

  const amountInBins: AmountIntoBin[] = new Array(binCount);

  const base = getQPriceBaseFactor(binStep);
  let inverseBasePrice = pow(base, -maxBinId);

  for (let binId = maxBinId; binId >= minBinId; binId--) {
    const delta = binId - activeId;
    const totalDeltaX = deltaX * BigInt(delta);
    const amountX =
      ((x0 + totalDeltaX) * inverseBasePrice) >> BigInt(SCALE_OFFSET);
    const idx = binId - minBinId;
    amountInBins[idx] = {
      binId,
      amountX,
      amountY: 0n,
    };
    inverseBasePrice = (inverseBasePrice * base) >> BigInt(SCALE_OFFSET);
  }

  return amountInBins;
}

export function toAmountIntoBins(
  activeId: number,
  minDeltaId: number,
  maxDeltaId: number,
  deltaX: bigint,
  deltaY: bigint,
  x0: bigint,
  y0: bigint,
  binStep: number,
  favorXInActiveBin: boolean,
): AmountIntoBin[] {
  if (onlyDepositToBidSide(maxDeltaId, favorXInActiveBin)) {
    return getAmountInBinsBidSide(activeId, minDeltaId, maxDeltaId, deltaY, y0);
  }

  if (onlyDepositToAskSide(minDeltaId, favorXInActiveBin)) {
    return getAmountInBinsAskSide(
      activeId,
      binStep,
      minDeltaId,
      maxDeltaId,
      deltaX,
      x0,
    );
  }

  const [bidSideEndDeltaId, askSideStartDeltaId] = favorXInActiveBin
    ? [-1, 0]
    : [0, 1];

  const amountInBinsBidSide = getAmountInBinsBidSide(
    activeId,
    minDeltaId,
    bidSideEndDeltaId,
    deltaY,
    y0,
  );

  const amountInBinsAskSide = getAmountInBinsAskSide(
    activeId,
    binStep,
    askSideStartDeltaId,
    maxDeltaId,
    deltaX,
    x0,
  );

  return amountInBinsBidSide.concat(amountInBinsAskSide);
}

function getLiquidity(x: bigint, y: bigint, price: bigint) {
  const px = price * x;
  const shly = y << BigInt(SCALE_OFFSET);
  return px + shly;
}

function computeCompositionFee(
  binStep: number,
  sParameters: sParameters,
  vParameters: vParameters,
  outAmountX: bigint,
  inAmountX: bigint,
  outAmountY: bigint,
  inAmountY: bigint,
) {
  if (outAmountX > inAmountX) {
    const delta = inAmountY - outAmountY;
    const totalFeeRate = getTotalFee(binStep, sParameters, vParameters);
    const feeAmount = delta * totalFeeRate;
    return (feeAmount * (FEE_PRECISION + totalFeeRate)) / FEE_PRECISION ** 2n;
  }
  return 0n;
}

function simulateDepositBin(
  binId: number,
  binStep: number,
  amountX: bigint,
  amountY: bigint,
  bin: Bin | null,
) {
  if (!bin) {
    return {
      amountXIntoBin: amountX,
      amountYIntoBin: amountY,
    };
  }

  const price = getQPriceFromId(binId, binStep);
  const inLiquidity = getLiquidity(amountX, amountY, price);
  const binLiquidity = getLiquidity(bin.amountX, bin.amountY, price);

  if (bin.liquiditySupply === 0n) {
    return {
      amountXIntoBin: amountX,
      amountYIntoBin: amountY,
    };
  }

  const liquidityShare = (inLiquidity * bin.liquiditySupply) / binLiquidity;
  const updatedBinXAmount = bin.amountX + amountX;
  const updatedBinYAmount = bin.amountY + amountY;
  const updatedBinSupply = bin.liquiditySupply + liquidityShare;

  let amountXIntoBin = liquidityShare * (updatedBinXAmount / updatedBinSupply);
  let amountYIntoBin = liquidityShare * (updatedBinYAmount / updatedBinSupply);

  if (amountXIntoBin > amountX) {
  }

  return {
    amountXIntoBin,
    amountYIntoBin,
  };
}

interface SimulateWithdrawResult {
  liquidityAndFeeXWithdrawn: bigint;
  liquidityAndFeeYWithdrawn: bigint;
  rewardsAmountClaimed: bigint[];
}

interface SimulateDepositResult {
  totalAmountXDeposited: bigint;
  totalAmountYDeposited: bigint;
  actualTotalAmountXDeposited: bigint;
  actualTotalAmountYDeposited: bigint;
  actualLiquidityAndFeeXWithdrawn: bigint;
  actualLiquidityAndFeeYWithdrawn: bigint;
}

export interface CreateRebalancePositionParams {
  rpc: DlmmRpc;
  pairAddress: Address;
  positionAddress: Address;
  positionData: PositionData;
  shouldClaimFee: boolean;
  shouldClaimReward: boolean;
}

export class RebalancePosition {
  public address: Address;
  public lowerBinId: number;
  public upperBinId: number;
  public lbPair: LbPair;
  public owner: Address;
  public shouldClaimFee: boolean;
  public shouldClaimReward: boolean;
  public rebalancePositionBinData: RebalancePositionBinData[];
  public activeBin: Bin | null;
  public currentTimestamp: bigint;

  constructor(
    positionAddress: Address,
    positionData: PositionData,
    lbPair: LbPair,
    activeBin: Bin | null,
    shouldClaimFee: boolean,
    shouldClaimReward: boolean,
    currentTimestamp: bigint,
  ) {
    this.address = positionAddress;
    this.rebalancePositionBinData = toRebalancePositionBinData(positionData);
    this.lowerBinId = positionData.lowerBinId;
    this.upperBinId = positionData.upperBinId;
    this.lbPair = lbPair;
    this.shouldClaimFee = shouldClaimFee;
    this.shouldClaimReward = shouldClaimReward;
    this.owner = positionData.owner;
    this.activeBin = activeBin;
    this.currentTimestamp = currentTimestamp;
  }

  static async create(
    params: CreateRebalancePositionParams,
  ): Promise<RebalancePosition> {
    const {
      rpc,
      positionAddress,
      pairAddress,
      positionData,
      shouldClaimFee,
      shouldClaimReward,
    } = params;
    const accounts = await fetchEncodedAccounts(rpc, [
      pairAddress,
      SYSVAR_CLOCK_ADDRESS,
    ]);
    assertAccountsExist(accounts);
    const [lbPairAccount, clockAccount] = accounts;

    if (!containsBytes(lbPairAccount.data, LB_PAIR_DISCRIMINATOR, 0))
      throw new Error("Invalid account discriminator");
    const lbPair = getLbPairDecoder().decode(lbPairAccount.data);
    const clock = ClockLayout.decode(clockAccount.data);

    return new RebalancePosition(
      positionAddress,
      positionData,
      lbPair,
      null,
      shouldClaimFee,
      shouldClaimReward,
      clock.unixTimestamp,
    );
  }

  _simulateDeposit(
    binStep: number,
    tokenXDecimal: number,
    tokenYDecimal: number,
    deposits: RebalanceWithDeposit[],
    simulatedWithdrawResult: SimulateWithdrawResult,
  ): {
    result: SimulateDepositResult;
    depositParams: RebalanceAddLiquidityParam[];
  } {
    const { liquidityAndFeeXWithdrawn, liquidityAndFeeYWithdrawn } =
      simulatedWithdrawResult;

    const activeId = this.lbPair.activeId;
    const depositBinIds = getDepositBinIds(activeId, deposits);

    if (depositBinIds.length > 0) {
      const depositMinBinId = depositBinIds[0];
      const depositMaxBinId = depositBinIds[depositBinIds.length - 1];

      this._simulateResize(
        depositMinBinId,
        depositMaxBinId,
        binStep,
        tokenXDecimal,
        tokenYDecimal,
      );
    }

    let totalAmountXDeposited = 0n;
    let totalAmountYDeposited = 0n;

    const addLiquidityParam: RebalanceAddLiquidityParam[] = [];

    for (const {
      x0,
      y0,
      favorXInActiveBin,
      deltaX,
      deltaY,
      minDeltaId,
      maxDeltaId,
    } of deposits) {
      const params = buildBitFlagAndNegateStrategyParameters(
        x0,
        y0,
        deltaX,
        deltaY,
      );

      addLiquidityParam.push({
        minDeltaId,
        maxDeltaId,
        x0: params.x0,
        y0: params.y0,
        deltaX: params.deltaX,
        deltaY: params.deltaY,
        bitFlag: params.bitFlag,
        padding: new Uint8Array(16),
        favorXInActiveId: favorXInActiveBin,
      });

      const amountIntoBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      for (const { binId, amountX, amountY } of amountIntoBins) {
        totalAmountXDeposited = totalAmountXDeposited + amountX;
        totalAmountYDeposited = totalAmountYDeposited + amountY;

        const idx = this.rebalancePositionBinData.findIndex(
          (data) => data.binId == binId,
        );

        if (binId === activeId) {
          const vParameters = Object.assign({}, this.lbPair.vParameters);
          const sParameters = Object.assign({}, this.lbPair.parameters);
          DLMM.updateReference(
            activeId,
            vParameters,
            sParameters,
            Number(this.currentTimestamp),
          );
          DLMM.updateVolatilityAccumulator(vParameters, sParameters, activeId);
          const { amountXIntoBin, amountYIntoBin } = simulateDepositBin(
            binId,
            binStep,
            amountX,
            amountY,
            this.activeBin,
          );
          const feeY = computeCompositionFee(
            binStep,
            sParameters,
            vParameters,
            amountXIntoBin,
            amountX,
            amountYIntoBin,
            amountY,
          );
          const feeX = computeCompositionFee(
            binStep,
            sParameters,
            vParameters,
            amountYIntoBin,
            amountY,
            amountXIntoBin,
            amountX,
          );
          const amountXIntoBinExcludeFee = amountXIntoBin - feeX;
          const amountYIntoBinExcludeFee = amountYIntoBin - feeY;
          this.rebalancePositionBinData[idx].amountX =
            this.rebalancePositionBinData[idx].amountX +
            amountXIntoBinExcludeFee;
          this.rebalancePositionBinData[idx].amountY =
            this.rebalancePositionBinData[idx].amountY +
            amountYIntoBinExcludeFee;
        } else {
          this.rebalancePositionBinData[idx].amountX =
            this.rebalancePositionBinData[idx].amountX + amountX;
          this.rebalancePositionBinData[idx].amountY =
            this.rebalancePositionBinData[idx].amountY + amountY;
        }
      }
    }

    let actualTotalAmountXDeposited = totalAmountXDeposited;
    let actualTotalAmountYDeposited = totalAmountYDeposited;
    let actualLiquidityAndFeeXWithdrawn = liquidityAndFeeXWithdrawn;
    let actualLiquidityAndFeeYWithdrawn = liquidityAndFeeYWithdrawn;

    if (actualTotalAmountXDeposited > actualLiquidityAndFeeXWithdrawn) {
      actualTotalAmountXDeposited =
        actualTotalAmountXDeposited - actualLiquidityAndFeeXWithdrawn;
      actualLiquidityAndFeeXWithdrawn = 0n;
    } else {
      actualLiquidityAndFeeXWithdrawn =
        actualLiquidityAndFeeXWithdrawn - actualTotalAmountXDeposited;
      actualTotalAmountXDeposited = 0n;
    }

    if (actualTotalAmountYDeposited > actualLiquidityAndFeeYWithdrawn) {
      actualTotalAmountYDeposited =
        actualTotalAmountYDeposited - actualLiquidityAndFeeYWithdrawn;
      actualLiquidityAndFeeYWithdrawn = 0n;
    } else {
      actualLiquidityAndFeeYWithdrawn =
        actualLiquidityAndFeeYWithdrawn - actualTotalAmountYDeposited;
      actualTotalAmountYDeposited = 0n;
    }

    return {
      result: {
        totalAmountXDeposited,
        totalAmountYDeposited,
        actualLiquidityAndFeeXWithdrawn,
        actualLiquidityAndFeeYWithdrawn,
        actualTotalAmountXDeposited,
        actualTotalAmountYDeposited,
      },
      depositParams: addLiquidityParam,
    };
  }

  _simulateResize(
    depositMinBinId: number,
    depositMaxBinId: number,
    binStep: number,
    tokenXDecimal: number,
    tokenYDecimal: number,
  ) {
    const tokenXMultiplier = new Decimal(10 ** tokenXDecimal);
    const tokenYMultiplier = new Decimal(10 ** tokenYDecimal);

    const [minBinId, maxBinId] = findMinMaxBinIdWithLiquidity(
      this.rebalancePositionBinData,
    );

    const newMinBinId = Math.min(
      depositMinBinId,
      minBinId ?? Number.MAX_SAFE_INTEGER,
    );
    const newMaxBinId = Math.max(
      depositMaxBinId,
      maxBinId ?? Number.MIN_SAFE_INTEGER,
    );

    if (newMinBinId < this.lowerBinId) {
      const binCountToExpand = this.lowerBinId - depositMinBinId;
      for (let i = 1; i <= binCountToExpand; i++) {
        const binId = this.lowerBinId - i;
        const price = getPriceOfBinByBinId(binId, binStep);
        const adjustedPrice = price.mul(tokenXMultiplier).div(tokenYMultiplier);

        this.rebalancePositionBinData.unshift({
          binId,
          price: adjustedPrice.toString(),
          pricePerToken: adjustedPrice.toString(),
          amountX: 0n,
          amountY: 0n,
          claimableRewardAmount: [0n, 0n],
          claimableFeeXAmount: 0n,
          claimableFeeYAmount: 0n,
        });
      }
    } else {
      const binCountToShrink = newMinBinId - this.lowerBinId;
      for (let i = 1; i <= binCountToShrink; i++) {
        this.rebalancePositionBinData.shift();
      }
    }

    if (newMaxBinId > this.upperBinId) {
      const binCountToExpand = newMaxBinId - this.upperBinId;
      for (let i = 1; i <= binCountToExpand; i++) {
        const binId = this.upperBinId + i;
        const price = getPriceOfBinByBinId(binId, binStep);
        const adjustedPrice = price.mul(tokenXMultiplier).div(tokenYMultiplier);

        this.rebalancePositionBinData.push({
          binId,
          price: adjustedPrice.toString(),
          pricePerToken: adjustedPrice.toString(),
          amountX: 0n,
          amountY: 0n,
          claimableRewardAmount: [0n, 0n],
          claimableFeeXAmount: 0n,
          claimableFeeYAmount: 0n,
        });
      }
    } else {
      const binCountToShrink = this.upperBinId - newMaxBinId;
      for (let i = 1; i <= binCountToShrink; i++) {
        this.rebalancePositionBinData.pop();
      }
    }

    this.lowerBinId = newMinBinId;
    this.upperBinId = newMaxBinId;
  }

  _simulateWithdraw(withdraws: RebalanceWithWithdraw[]): {
    result: SimulateWithdrawResult;
    withdrawParams: RebalanceRemoveLiquidityParam[];
  } {
    let liquidityAndFeeXWithdrawn = 0n;
    let liquidityAndFeeYWithdrawn = 0n;
    let rewardsAmountClaimed = [0n, 0n];

    const activeId = this.lbPair.activeId;

    for (const { minBinId, maxBinId, bps } of withdraws) {
      const fromBinId = minBinId ?? activeId;
      const toBinId = maxBinId ?? activeId;

      const binIds = binRangeToBinIdArray(fromBinId, toBinId).filter(
        (binId) => binId >= this.lowerBinId && binId <= this.upperBinId,
      );

      for (const binId of binIds) {
        const idx = this.rebalancePositionBinData.findIndex(
          (b) => b.binId === binId,
        );

        const binData = this.rebalancePositionBinData[idx];

        // 1. Withdraw
        const amountXWithdrawn =
          (binData.amountX * BigInt(bps)) / BigInt(BASIS_POINT_MAX);
        const amountYWithdrawn =
          (binData.amountY * BigInt(bps)) / BigInt(BASIS_POINT_MAX);

        liquidityAndFeeXWithdrawn =
          liquidityAndFeeXWithdrawn + amountXWithdrawn;
        liquidityAndFeeYWithdrawn =
          liquidityAndFeeYWithdrawn + amountYWithdrawn;

        binData.amountX = binData.amountX - amountXWithdrawn;
        binData.amountY = binData.amountY - amountYWithdrawn;

        // 2. Claim fee
        if (this.shouldClaimFee) {
          liquidityAndFeeXWithdrawn =
            liquidityAndFeeXWithdrawn + binData.claimableFeeXAmount;
          liquidityAndFeeYWithdrawn =
            liquidityAndFeeYWithdrawn + binData.claimableFeeYAmount;

          binData.claimableFeeXAmount = 0n;
          binData.claimableFeeYAmount = 0n;
        }

        // 3. Claim reward
        if (this.shouldClaimReward) {
          for (const [idx, amount] of binData.claimableRewardAmount.entries()) {
            rewardsAmountClaimed[idx] = rewardsAmountClaimed[idx] + amount;
            binData.claimableRewardAmount[idx] = 0n;
          }
        }

        // Update state
        this.rebalancePositionBinData[idx] = binData;
      }
    }

    const withdrawParams: RebalanceRemoveLiquidityParam[] = withdraws.map(
      ({ minBinId, maxBinId, bps }) => {
        return {
          minBinId,
          maxBinId,
          bps,
          padding: new Uint8Array(16),
        };
      },
    );

    return {
      result: {
        liquidityAndFeeXWithdrawn,
        liquidityAndFeeYWithdrawn,
        rewardsAmountClaimed,
      },
      withdrawParams,
    };
  }

  async simulateRebalance(
    rpc: DlmmRpc,
    binStep: number,
    tokenXDecimal: number,
    tokenYDecimal: number,
    withdraws: RebalanceWithWithdraw[],
    deposits: RebalanceWithDeposit[],
  ): Promise<SimulateRebalanceResp> {
    if (withdraws.length == 0 && deposits.length == 0) {
      throw "No rebalance action";
    }

    const activeId = this.lbPair.activeId;

    withdraws = validateAndSortRebalanceWithdraw(withdraws, activeId);
    deposits = validateAndSortRebalanceDeposit(deposits);

    const beforeWidth = getPositionWidthWithMinWidth(
      this.lowerBinId,
      this.upperBinId,
    );

    const { withdrawParams, result: withdrawResult } =
      this._simulateWithdraw(withdraws);

    const { depositParams, result: depositResult } = this._simulateDeposit(
      binStep,
      tokenXDecimal,
      tokenYDecimal,
      deposits,
      withdrawResult,
    );

    const afterWidth = getPositionWidthWithMinWidth(
      this.lowerBinId,
      this.upperBinId,
    );

    const widthDelta = afterWidth - beforeWidth;

    let rentalCostLamports = 0n;

    if (widthDelta != 0) {
      const sizeChanges = Math.abs(widthDelta) * POSITION_BIN_DATA_SIZE;
      const [minimumLamports, rentExemptionLamports] = await Promise.all([
        rpc.getMinimumBalanceForRentExemption(0n).send(),
        rpc.getMinimumBalanceForRentExemption(BigInt(sizeChanges)).send(),
      ]);

      const lamportChanges = rentExemptionLamports - minimumLamports;

      if (widthDelta > 0) {
        rentalCostLamports = rentalCostLamports + lamportChanges;
      } else {
        rentalCostLamports = rentalCostLamports - lamportChanges;
      }
    }

    return {
      amountXDeposited: depositResult.totalAmountXDeposited,
      amountYDeposited: depositResult.totalAmountYDeposited,
      actualAmountXDeposited: depositResult.actualTotalAmountXDeposited,
      actualAmountYDeposited: depositResult.actualTotalAmountYDeposited,
      actualAmountXWithdrawn: depositResult.actualLiquidityAndFeeXWithdrawn,
      actualAmountYWithdrawn: depositResult.actualLiquidityAndFeeYWithdrawn,
      rewardAmountsClaimed: withdrawResult.rewardsAmountClaimed,
      withdrawParams,
      depositParams,
      rentalCostLamports,
    };
  }

  totalAmounts(): bigint[] {
    let totalAmountX = 0n;
    let totalAmountY = 0n;

    for (const binData of this.rebalancePositionBinData) {
      totalAmountX = totalAmountX + binData.amountX;
      totalAmountY = totalAmountY + binData.amountY;
    }

    return [totalAmountX, totalAmountY];
  }

  totalFeeAmounts(): bigint[] {
    let totalFeeXAmount = 0n;
    let totalFeeYAmount = 0n;

    for (const binData of this.rebalancePositionBinData) {
      totalFeeXAmount = totalFeeXAmount + binData.claimableFeeXAmount;
      totalFeeYAmount = totalFeeYAmount + binData.claimableFeeYAmount;
    }

    return [totalFeeXAmount, totalFeeYAmount];
  }

  totalRewardAmounts(): bigint[] {
    let totalRewardAmounts = [0n, 0n];

    for (const binData of this.rebalancePositionBinData) {
      totalRewardAmounts[0] =
        totalRewardAmounts[0] + binData.claimableRewardAmount[0];
      totalRewardAmounts[1] =
        totalRewardAmounts[1] + binData.claimableRewardAmount[1];
    }

    return totalRewardAmounts;
  }
}

function getPositionWidthWithMinWidth(lowerBinId: number, upperBinId: number) {
  const width = upperBinId - lowerBinId + 1;
  return Math.max(width, Number(DEFAULT_BIN_PER_POSITION));
}

function validateAndSortRebalanceDeposit(deposits: RebalanceWithDeposit[]) {
  const sortedDeposits = deposits.sort((a, b) => a.minDeltaId - b.minDeltaId);

  for (const deposit of deposits) {
    if (deposit.minDeltaId > deposit.maxDeltaId) {
      throw "Invalid minDeltaId or maxDeltaId";
    }
  }

  for (let i = 1; i < sortedDeposits.length; i++) {
    const prevDeposit = sortedDeposits[i - 1];
    const currDeposit = sortedDeposits[i];

    if (prevDeposit.maxDeltaId >= currDeposit.minDeltaId) {
      throw "Overlap deposit bin range";
    }
  }

  return sortedDeposits;
}

function validateAndSortRebalanceWithdraw(
  withdraws: RebalanceWithWithdraw[],
  activeId: number,
) {
  const filledWithdraws: RebalanceWithWithdraw[] = [];

  for (const { minBinId, maxBinId, bps } of withdraws) {
    if (bps < 0 || bps > BASIS_POINT_MAX) {
      throw "Invalid bps";
    }

    const filledMinBinId = minBinId ?? activeId;
    const filledMaxBinId = maxBinId ?? activeId;

    if (filledMinBinId > filledMaxBinId) {
      throw "Invalid minBinId or maxBinId";
    }

    filledWithdraws.push({
      minBinId: filledMinBinId,
      maxBinId: filledMaxBinId,
      bps,
    });
  }

  filledWithdraws.sort((a, b) => {
    return a.minBinId - b.minBinId;
  });

  for (let i = 1; i < filledWithdraws.length; i++) {
    const prev = filledWithdraws[i - 1];
    const curr = filledWithdraws[i];
    if (curr.minBinId <= prev.maxBinId) {
      throw "Overlap withdraw bin range";
    }
  }

  return filledWithdraws;
}

interface RebalancePositionBinData {
  /// Bin ID
  binId: number;
  /// Price of the bin
  price: string;
  /// Price per token of the bin
  pricePerToken: string;
  /// Amount X in the bin
  amountX: bigint;
  /// Amount Y in the bin
  amountY: bigint;
  /// Claimable reward amount in the bin
  claimableRewardAmount: bigint[];
  /// Claimable fee X amount in the bin
  claimableFeeXAmount: bigint;
  /// Claimable fee Y amount in the bin
  claimableFeeYAmount: bigint;
}

export interface RebalanceWithDeposit {
  /// minBinId = activeId + minDeltaId
  minDeltaId: number;
  /// maxBinId = activeId + maxDeltaId
  maxDeltaId: number;
  /// X0
  x0: bigint;
  /// Y0
  y0: bigint;
  /// Delta X
  deltaX: bigint;
  /// Delta Y
  deltaY: bigint;
  /// Deposit token X or Y in active bin
  favorXInActiveBin: boolean;
}

export interface RebalanceWithWithdraw {
  /// Withdraw start from minBinId. When it's `null`, it will start from activeId.
  minBinId: number | null;
  /// Withdraw end at maxBinId. When it's `null`, it will end at activeId.
  maxBinId: number | null;
  /// BPS of liquidity to be withdrawn from minBinId to maxBinId
  bps: number;
}

export interface SimulateRebalanceResp {
  amountXDeposited: bigint;
  amountYDeposited: bigint;
  actualAmountXDeposited: bigint;
  actualAmountYDeposited: bigint;
  actualAmountXWithdrawn: bigint;
  actualAmountYWithdrawn: bigint;
  rewardAmountsClaimed: bigint[];
  depositParams: RebalanceAddLiquidityParam[];
  withdrawParams: RebalanceRemoveLiquidityParam[];
  rentalCostLamports: bigint;
}

function binRangeToBinIdArray(minBinId: number, maxBinId: number): number[] {
  const binIdArray = [];

  const fromBinId = minBinId;
  const toBinId = maxBinId;

  for (let binId = fromBinId; binId <= toBinId; binId++) {
    binIdArray.push(binId);
  }

  return binIdArray;
}

export async function getRebalanceBinArrayIndexesAndBitmapCoverage(
  adds: RebalanceAddLiquidityParam[],
  removes: RebalanceRemoveLiquidityParam[],
  activeId: number,
  pairAddress: Address,
  programAddress: Address,
): Promise<{
  binArrayIndexes: bigint[];
  binArrayBitmap: Address | null;
}> {
  let indexMap: Map<number, boolean> = new Map();
  removes.forEach((value) => {
    let minBinId = value.minBinId;
    if (minBinId == null) {
      minBinId = activeId;
    }
    let maxBinId = value.maxBinId;
    if (maxBinId == null) {
      maxBinId = activeId;
    }
    let binArrayIndex = binIdToBinArrayIndex(minBinId);
    const upperBinId = maxBinId;
    while (true) {
      indexMap.set(Number(binArrayIndex), true);
      const [binArrayLowerBinId, binArrayUpperBinId] =
        getBinArrayLowerUpperBinId(binArrayIndex);

      if (
        upperBinId >= binArrayLowerBinId &&
        upperBinId <= binArrayUpperBinId
      ) {
        break;
      } else {
        binArrayIndex = binArrayIndex + 1n;
      }
    }
  });

  adds.forEach((value) => {
    const minBinId = activeId + value.minDeltaId;
    const maxBinId = activeId + value.maxDeltaId;

    let binArrayIndex = binIdToBinArrayIndex(minBinId);
    const upperBinId = maxBinId;
    while (true) {
      indexMap.set(Number(binArrayIndex), true);
      const [binArrayLowerBinId, binArrayUpperBinId] =
        getBinArrayLowerUpperBinId(binArrayIndex);

      if (
        upperBinId >= binArrayLowerBinId &&
        upperBinId <= binArrayUpperBinId
      ) {
        break;
      } else {
        binArrayIndex = binArrayIndex + 1n;
      }
    }
  });

  const binArrayIndexes = Array.from(indexMap.keys()).map((idx) => BigInt(idx));

  const requireBitmapExtension = binArrayIndexes.some((index) =>
    isOverflowDefaultBinArrayBitmap(index),
  );

  return {
    binArrayIndexes,
    binArrayBitmap: requireBitmapExtension
      ? (await deriveBinArrayBitmapExtension(pairAddress, programAddress))[0]
      : null,
  };
}
