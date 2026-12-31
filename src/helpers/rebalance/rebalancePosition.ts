import {
  address,
  assertAccountsExist,
  containsBytes,
  fetchEncodedAccounts,
  type Address,
} from "@solana/kit";
import Decimal from "decimal.js";
import { DLMM } from "../../dlmm";
import {
  BASIS_POINT_MAX,
  DEFAULT_BIN_PER_POSITION,
  FEE_PRECISION,
  MINIMUM_LIQUIDITY,
  SCALE_OFFSET,
} from "../../constants";
import {
  decodeBinArray,
  getLbPairDecoder,
  LB_PAIR_DISCRIMINATOR,
} from "../../generated";
import {
  Bin,
  BinLiquidity,
  Clock,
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
  getBinFromBinArray,
  isOverflowDefaultBinArrayBitmap,
} from "../binArray";
import { deriveBinArray } from "../derive";
import { getTotalFee } from "../fee";
import { chunkedGetMultipleAccountInfos } from "..";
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
      positionLiquidity,
      binXAmount,
      binYAmount,
      binLiquidity,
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
        liquidityShare: BigInt(positionLiquidity),
        binAmountX: BigInt(binXAmount),
        binAmountY: BigInt(binYAmount),
        binLiquiditySupply: BigInt(binLiquidity),
        claimableRewardAmount: positionRewardAmount.map((amount) =>
          BigInt(amount),
        ),
        claimableFeeXAmount: BigInt(positionFeeXAmount),
        claimableFeeYAmount: BigInt(positionFeeYAmount),
      };
    },
  );
}

function findMinMaxBinIdWithLiquidity(
  rebalancePositionBinData: RebalancePositionBinData[],
) {
  let minBinId = null;
  let maxBinId = null;

  for (const binData of rebalancePositionBinData) {
    if (
      binData.liquidityShare === 0n &&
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

function getLiquidityShare(
  inLiquidity: bigint,
  binLiquidity: bigint,
  liquiditySupply: bigint,
) {
  return (inLiquidity * liquiditySupply) / binLiquidity;
}

function getPositionAmount(
  liquidityShare: bigint,
  binAmount: bigint,
  liquiditySupply: bigint,
) {
  return liquiditySupply === 0n
    ? 0n
    : (liquidityShare * binAmount) / liquiditySupply;
}

function refreshPositionAmounts(binData: RebalancePositionBinData) {
  binData.amountX = getPositionAmount(
    binData.liquidityShare,
    binData.binAmountX,
    binData.binLiquiditySupply,
  );
  binData.amountY = getPositionAmount(
    binData.liquidityShare,
    binData.binAmountY,
    binData.binLiquiditySupply,
  );
}

function getDepositParameters(
  lbPair: LbPair,
  timestamp: bigint,
  isActiveBin: boolean,
) {
  const vParameters = Object.assign({}, lbPair.vParameters);
  const sParameters = Object.assign({}, lbPair.parameters);
  if (isActiveBin) {
    DLMM.updateReference(
      lbPair.activeId,
      vParameters,
      sParameters,
      Number(timestamp),
    );
    DLMM.updateVolatilityAccumulator(vParameters, sParameters, lbPair.activeId);
  }
  return { sParameters, vParameters };
}

function getDepositBinResult(
  binStep: number,
  sParameters: sParameters,
  vParameters: vParameters,
  binId: number,
  amountX: bigint,
  amountY: bigint,
  bin: Pick<
    RebalancePositionBinData,
    "binAmountX" | "binAmountY" | "binLiquiditySupply"
  >,
  isActiveBin: boolean,
) {
  const price = getQPriceFromId(binId, binStep);
  const inLiquidity = getLiquidity(amountX, amountY, price);
  const binLiquidity = getLiquidity(bin.binAmountX, bin.binAmountY, price);
  const supply = bin.binLiquiditySupply;

  const liquidityShare =
    supply === 0n
      ? inLiquidity
      : getLiquidityShare(inLiquidity, binLiquidity, supply);

  const noFee = {
    liquidityShare,
    amountXDelta: amountX,
    amountYDelta: amountY,
  };

  if (supply === 0n || !isActiveBin) {
    return noFee;
  }

  const outAmountX = getPositionAmount(
    liquidityShare,
    amountX + bin.binAmountX,
    supply + liquidityShare,
  );
  const outAmountY = getPositionAmount(
    liquidityShare,
    amountY + bin.binAmountY,
    supply + liquidityShare,
  );

  if (outAmountX <= amountX && outAmountY <= amountY) {
    return noFee;
  }

  const swapForY = outAmountY > amountY;
  const collectOnInputOnly = sParameters.collectFeeMode === 0;
  const feesOnInput = collectOnInputOnly || !swapForY;
  const feesOnTokenX = collectOnInputOnly && swapForY;

  const deltaAmount = feesOnTokenX
    ? absDiff(outAmountX, amountX)
    : absDiff(outAmountY, amountY);
  const totalFeeRate = getTotalFee(binStep, sParameters, vParameters);
  const compositionFee =
    (deltaAmount * totalFeeRate * (FEE_PRECISION + totalFeeRate)) /
    FEE_PRECISION ** 2n;
  const protocolFee =
    (compositionFee * BigInt(sParameters.protocolShare)) /
    BigInt(BASIS_POINT_MAX);

  const compositionFeeX = feesOnTokenX ? compositionFee : 0n;
  const compositionFeeY = feesOnTokenX ? 0n : compositionFee;
  const protocolFeeX = feesOnTokenX ? protocolFee : 0n;
  const protocolFeeY = feesOnTokenX ? 0n : protocolFee;

  let userLiquidity: bigint;
  let updatedBinLiquidity: bigint;

  if (feesOnInput) {
    userLiquidity = getLiquidity(
      amountX - compositionFeeX,
      amountY - compositionFeeY,
      price,
    );
    updatedBinLiquidity = getLiquidity(
      bin.binAmountX + compositionFeeX - protocolFeeX,
      bin.binAmountY + compositionFeeY - protocolFeeY,
      price,
    );
  } else {
    const compositionFeeLiquidity = getLiquidity(
      compositionFeeX,
      compositionFeeY,
      price,
    );
    const protocolFeeLiquidity = getLiquidity(
      protocolFeeX,
      protocolFeeY,
      price,
    );
    userLiquidity = inLiquidity - compositionFeeLiquidity;
    updatedBinLiquidity =
      binLiquidity + compositionFeeLiquidity - protocolFeeLiquidity;
  }

  return {
    liquidityShare: getLiquidityShare(
      userLiquidity,
      updatedBinLiquidity,
      supply,
    ),
    amountXDelta: amountX - protocolFeeX,
    amountYDelta: amountY - protocolFeeY,
  };
}

export type BinDepositState = Pick<
  BinLiquidity,
  "xAmount" | "yAmount" | "supply"
> & { positionShare?: bigint };

/**
 * Returns the bins of a deposit that the program rejects for the position's
 * liquidity share: the share the deposit adds rounds to zero, or the
 * position's share in the bin stays below `MINIMUM_LIQUIDITY`. The share is
 * computed as the program computes it for a deposit at `lbPair` and `clock`,
 * with the composition fee of a deposit into the active bin.
 *
 * @param amounts The amount each bin receives after transfer fees, as
 * `toAmountsBothSideByStrategy` returns them.
 * @param lbPair The pair state, such as `dlmm.lbPair`.
 * @param clock The clock, such as `dlmm.clock`.
 * @param binStates Bins that already hold liquidity, by bin ID: a `BinLiquidity`
 * from `getBinsBetweenLowerAndUpperBound`, with the position's
 * `positionLiquidity` from `getPosition` as `positionShare`. A bin not in the
 * map counts as empty.
 */
export function findBinsBelowMinimumLiquidity(
  amounts: { binId: number; amountX: bigint; amountY: bigint }[],
  lbPair: LbPair,
  clock: Clock,
  binStates?: Map<number, BinDepositState>,
): { binId: number; amountX: bigint; amountY: bigint }[] {
  return amounts.filter(({ binId, amountX, amountY }) => {
    if (amountX === 0n && amountY === 0n) {
      return false;
    }

    const state = binStates?.get(binId);
    const isActiveBin = binId === lbPair.activeId;
    const { sParameters, vParameters } = getDepositParameters(
      lbPair,
      clock.unixTimestamp,
      isActiveBin,
    );
    const { liquidityShare } = getDepositBinResult(
      lbPair.binStep,
      sParameters,
      vParameters,
      binId,
      amountX,
      amountY,
      {
        binAmountX: state?.xAmount ?? 0n,
        binAmountY: state?.yAmount ?? 0n,
        binLiquiditySupply: state?.supply ?? 0n,
      },
      isActiveBin,
    );

    return (
      liquidityShare === 0n ||
      (state?.positionShare ?? 0n) + liquidityShare < MINIMUM_LIQUIDITY
    );
  });
}

function absDiff(a: bigint, b: bigint) {
  return a > b ? a - b : b - a;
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
  public pairAddress: Address;
  public programAddress: Address;
  /** Width of the position before the simulated rebalance. */
  public readonly initialWidth: number;
  /** Bins the simulated rebalance adds to the position. */
  public expandedBinRanges: [number, number][] = [];

  constructor(
    positionAddress: Address,
    positionData: PositionData,
    lbPair: LbPair,
    activeBin: Bin | null,
    shouldClaimFee: boolean,
    shouldClaimReward: boolean,
    currentTimestamp: bigint,
    pairAddress: Address,
    programAddress: Address,
  ) {
    this.address = positionAddress;
    this.rebalancePositionBinData = toRebalancePositionBinData(positionData);
    this.lowerBinId = positionData.lowerBinId;
    this.upperBinId = positionData.upperBinId;
    this.initialWidth = positionData.upperBinId - positionData.lowerBinId + 1;
    this.lbPair = lbPair;
    this.shouldClaimFee = shouldClaimFee;
    this.shouldClaimReward = shouldClaimReward;
    this.owner = positionData.owner;
    this.activeBin = activeBin;
    this.currentTimestamp = currentTimestamp;
    this.pairAddress = pairAddress;
    this.programAddress = programAddress;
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

    const [activeBinArrayAddress] = await deriveBinArray(
      pairAddress,
      binIdToBinArrayIndex(lbPair.activeId),
      lbPairAccount.programAddress,
    );
    const [activeBinArray] = await chunkedGetMultipleAccountInfos(rpc, [
      activeBinArrayAddress,
    ]);
    const activeBin = activeBinArray.exists
      ? getBinFromBinArray(lbPair.activeId, decodeBinArray(activeBinArray).data)
      : null;

    return new RebalancePosition(
      positionAddress,
      positionData,
      lbPair,
      activeBin,
      shouldClaimFee,
      shouldClaimReward,
      clock.unixTimestamp,
      pairAddress,
      lbPairAccount.programAddress,
    );
  }

  _simulateDeposit(
    binStep: number,
    deposits: RebalanceWithDeposit[],
    simulatedWithdrawResult: SimulateWithdrawResult,
  ): {
    result: SimulateDepositResult;
    depositParams: RebalanceAddLiquidityParam[];
  } {
    const { liquidityAndFeeXWithdrawn, liquidityAndFeeYWithdrawn } =
      simulatedWithdrawResult;

    const activeId = this.lbPair.activeId;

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

        if (amountX === 0n && amountY === 0n) {
          continue;
        }

        const binData = this.rebalancePositionBinData.find(
          (data) => data.binId == binId,
        )!;

        const isActiveBin = binId === activeId;
        const { sParameters, vParameters } = getDepositParameters(
          this.lbPair,
          this.currentTimestamp,
          isActiveBin,
        );

        const { liquidityShare, amountXDelta, amountYDelta } =
          getDepositBinResult(
            binStep,
            sParameters,
            vParameters,
            binId,
            amountX,
            amountY,
            binData,
            isActiveBin,
          );

        binData.binAmountX += amountXDelta;
        binData.binAmountY += amountYDelta;
        binData.binLiquiditySupply += liquidityShare;
        binData.liquidityShare += liquidityShare;
        refreshPositionAmounts(binData);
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

  async _fetchBinsOutsidePosition(
    rpc: DlmmRpc,
    addBinRange: [number, number],
  ): Promise<Map<number, Bin>> {
    const covered = new Set(
      this.rebalancePositionBinData.map((binData) => binData.binId),
    );
    const [newMinBinId, newMaxBinId] = this._resizedBinRange(addBinRange);
    const binIds: number[] = [];
    for (let binId = newMinBinId; binId <= newMaxBinId; binId++) {
      if (!covered.has(binId) && binId !== this.lbPair.activeId) {
        binIds.push(binId);
      }
    }

    const binArrayIndexes = [
      ...new Set(binIds.map((binId) => binIdToBinArrayIndex(binId))),
    ];
    const binArrayAddresses = await Promise.all(
      binArrayIndexes.map(
        async (index) =>
          (
            await deriveBinArray(this.pairAddress, index, this.programAddress)
          )[0],
      ),
    );
    const accounts = await chunkedGetMultipleAccountInfos(
      rpc,
      binArrayAddresses,
    );
    const binArrays = new Map(
      accounts.map((account, i) => [
        binArrayIndexes[i],
        account.exists && account.programAddress === this.programAddress
          ? decodeBinArray(account).data
          : null,
      ]),
    );

    const bins = new Map<number, Bin>();
    for (const binId of binIds) {
      const binArray = binArrays.get(binIdToBinArrayIndex(binId));
      if (binArray) {
        bins.set(binId, getBinFromBinArray(binId, binArray));
      }
    }
    return bins;
  }

  _resizedBinRange(addBinRange: [number, number] | null): [number, number] {
    const [minBinId, maxBinId] = findMinMaxBinIdWithLiquidity(
      this.rebalancePositionBinData,
    );

    if (minBinId == null || maxBinId == null) {
      return addBinRange ?? [this.lowerBinId, this.lowerBinId];
    }
    if (addBinRange) {
      return [
        Math.min(minBinId, addBinRange[0]),
        Math.max(maxBinId, addBinRange[1]),
      ];
    }
    return [minBinId, maxBinId];
  }

  _simulateResize(
    addBinRange: [number, number] | null,
    binStep: number,
    tokenXDecimal: number,
    tokenYDecimal: number,
    binsOutsidePosition: Map<number, Bin> = new Map(),
  ) {
    const tokenXMultiplier = new Decimal(10 ** tokenXDecimal);
    const tokenYMultiplier = new Decimal(10 ** tokenYDecimal);

    const [newMinBinId, newMaxBinId] = this._resizedBinRange(addBinRange);

    const existingBinData = new Map(
      this.rebalancePositionBinData.map((binData) => [binData.binId, binData]),
    );
    const activeId = this.lbPair.activeId;

    const rebalancePositionBinData: RebalancePositionBinData[] = [];
    for (let binId = newMinBinId; binId <= newMaxBinId; binId++) {
      const binData = existingBinData.get(binId);
      if (binData) {
        rebalancePositionBinData.push(binData);
        continue;
      }

      const price = getPriceOfBinByBinId(binId, binStep);
      const adjustedPrice = price.mul(tokenXMultiplier).div(tokenYMultiplier);
      const bin =
        binId === activeId ? this.activeBin : binsOutsidePosition.get(binId);

      rebalancePositionBinData.push({
        binId,
        price: price.toString(),
        pricePerToken: adjustedPrice.toString(),
        amountX: 0n,
        amountY: 0n,
        liquidityShare: 0n,
        binAmountX: bin?.amountX ?? 0n,
        binAmountY: bin?.amountY ?? 0n,
        binLiquiditySupply: bin?.liquiditySupply ?? 0n,
        claimableRewardAmount: [0n, 0n],
        claimableFeeXAmount: 0n,
        claimableFeeYAmount: 0n,
      });
    }

    this.rebalancePositionBinData = rebalancePositionBinData;
    this.expandedBinRanges = [
      [newMinBinId, Math.min(newMaxBinId, this.lowerBinId - 1)],
      [Math.max(newMinBinId, this.upperBinId + 1), newMaxBinId],
    ];
    this.lowerBinId = newMinBinId;
    this.upperBinId = newMaxBinId;
  }

  _simulateWithdraw(
    withdraws: RebalanceWithWithdraw[],
    deposits: RebalanceWithDeposit[],
  ): {
    result: SimulateWithdrawResult;
    withdrawParams: RebalanceRemoveLiquidityParam[];
  } {
    let liquidityAndFeeXWithdrawn = 0n;
    let liquidityAndFeeYWithdrawn = 0n;
    let rewardsAmountClaimed = [0n, 0n];

    const activeId = this.lbPair.activeId;

    const modifiedBinIds = new Set<number>();
    for (const { minBinId, maxBinId } of withdraws) {
      for (const binId of binRangeToBinIdArray(
        minBinId ?? activeId,
        maxBinId ?? activeId,
      )) {
        modifiedBinIds.add(binId);
      }
    }
    for (const { minDeltaId, maxDeltaId } of deposits) {
      for (const binId of binRangeToBinIdArray(
        activeId + minDeltaId,
        activeId + maxDeltaId,
      )) {
        modifiedBinIds.add(binId);
      }
    }

    for (const binData of this.rebalancePositionBinData) {
      if (!modifiedBinIds.has(binData.binId)) {
        continue;
      }

      if (this.shouldClaimFee) {
        liquidityAndFeeXWithdrawn =
          liquidityAndFeeXWithdrawn + binData.claimableFeeXAmount;
        liquidityAndFeeYWithdrawn =
          liquidityAndFeeYWithdrawn + binData.claimableFeeYAmount;

        binData.claimableFeeXAmount = 0n;
        binData.claimableFeeYAmount = 0n;
      }

      if (this.shouldClaimReward) {
        for (const [idx, amount] of binData.claimableRewardAmount.entries()) {
          rewardsAmountClaimed[idx] = rewardsAmountClaimed[idx] + amount;
          binData.claimableRewardAmount[idx] = 0n;
        }
      }
    }

    for (const { minBinId, maxBinId, bps } of withdraws) {
      const fromBinId = minBinId ?? activeId;
      const toBinId = maxBinId ?? activeId;

      const binIds = binRangeToBinIdArray(fromBinId, toBinId).filter(
        (binId) => binId >= this.lowerBinId && binId <= this.upperBinId,
      );

      for (const binId of binIds) {
        const binData = this.rebalancePositionBinData.find(
          (b) => b.binId === binId,
        )!;

        const shareToRemove =
          (binData.liquidityShare * BigInt(bps)) / BigInt(BASIS_POINT_MAX);

        if (shareToRemove === 0n) {
          continue;
        }

        const amountXWithdrawn = getPositionAmount(
          shareToRemove,
          binData.binAmountX,
          binData.binLiquiditySupply,
        );
        const amountYWithdrawn = getPositionAmount(
          shareToRemove,
          binData.binAmountY,
          binData.binLiquiditySupply,
        );

        liquidityAndFeeXWithdrawn =
          liquidityAndFeeXWithdrawn + amountXWithdrawn;
        liquidityAndFeeYWithdrawn =
          liquidityAndFeeYWithdrawn + amountYWithdrawn;

        binData.binAmountX -= amountXWithdrawn;
        binData.binAmountY -= amountYWithdrawn;
        binData.binLiquiditySupply -= shareToRemove;
        binData.liquidityShare -= shareToRemove;
        refreshPositionAmounts(binData);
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

    const { withdrawParams, result: withdrawResult } = this._simulateWithdraw(
      withdraws,
      deposits,
    );

    const addBinRange: [number, number] | null =
      deposits.length > 0
        ? [
            activeId + deposits[0].minDeltaId,
            activeId + deposits[deposits.length - 1].maxDeltaId,
          ]
        : null;

    this._simulateResize(
      addBinRange,
      binStep,
      tokenXDecimal,
      tokenYDecimal,
      addBinRange
        ? await this._fetchBinsOutsidePosition(rpc, addBinRange)
        : undefined,
    );

    const { depositParams, result: depositResult } = this._simulateDeposit(
      binStep,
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
  const minOf = (withdraw: RebalanceWithWithdraw) =>
    withdraw.minBinId ?? activeId;
  const maxOf = (withdraw: RebalanceWithWithdraw) =>
    withdraw.maxBinId ?? activeId;

  for (const withdraw of withdraws) {
    if (withdraw.bps < 0 || withdraw.bps > BASIS_POINT_MAX) {
      throw "Invalid bps";
    }

    if (
      (withdraw.minBinId == null && withdraw.maxBinId == null) ||
      minOf(withdraw) > maxOf(withdraw)
    ) {
      throw "Invalid minBinId or maxBinId";
    }
  }

  const sortedWithdraws = [...withdraws].sort((a, b) => minOf(a) - minOf(b));

  for (let i = 1; i < sortedWithdraws.length; i++) {
    if (minOf(sortedWithdraws[i]) <= maxOf(sortedWithdraws[i - 1])) {
      throw "Overlap withdraw bin range";
    }
  }

  return sortedWithdraws;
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
  /// Liquidity share of the position in the bin
  liquidityShare: bigint;
  /// Amount X of all liquidity in the bin
  binAmountX: bigint;
  /// Amount Y of all liquidity in the bin
  binAmountY: bigint;
  /// Liquidity supply of the bin
  binLiquiditySupply: bigint;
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
  maxActiveBinSlippage: number,
  pairAddress: Address,
  programAddress: Address,
  expandedBinRanges: [number, number][] = [],
): Promise<{
  binArrayIndexes: bigint[];
  binArrayBitmap: Address | null;
}> {
  const indexMap: Map<number, boolean> = new Map();
  const addBinArrayIndexes = (minBinId: number, maxBinId: number) => {
    const upperIndex = binIdToBinArrayIndex(maxBinId);
    for (
      let index = binIdToBinArrayIndex(minBinId);
      index <= upperIndex;
      index++
    ) {
      indexMap.set(Number(index), true);
    }
  };

  removes.forEach((value) => {
    addBinArrayIndexes(
      value.minBinId ?? activeId - maxActiveBinSlippage,
      value.maxBinId ?? activeId + maxActiveBinSlippage,
    );
  });

  adds.forEach((value) => {
    addBinArrayIndexes(
      activeId - maxActiveBinSlippage + value.minDeltaId,
      activeId + maxActiveBinSlippage + value.maxDeltaId,
    );
  });

  // The program reads the bin array of every bin it adds to the position, not only of the bins it deposits into
  expandedBinRanges.forEach(([minBinId, maxBinId]) => {
    if (minBinId <= maxBinId) addBinArrayIndexes(minBinId, maxBinId);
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
