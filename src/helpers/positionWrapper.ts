import { type Address, bytesEqual, type EncodedAccount } from "@solana/kit";
import { decodePositionV2 } from "../generated";
import {
  ExtendedPositionBinData,
  POSITION_MIN_SIZE,
  PositionV2,
  PositionVersion,
  UserFeeInfo,
  UserRewardInfo,
} from "../types";
import { getAccountDiscriminator } from "./accounts";
import { binIdToBinArrayIndex } from "./binArray";
import { deriveBinArray } from "./derive";
import { decodeExtendedPosition, getBinArrayIndexesCoverage } from "./position";

export interface IPosition {
  address(): Address;
  lowerBinId(): number;
  upperBinId(): number;
  liquidityShares(): bigint[];
  rewardInfos(): UserRewardInfo[];
  feeInfos(): UserFeeInfo[];
  lastUpdatedAt(): bigint;
  lbPair(): Address;
  totalClaimedFeeXAmount(): bigint;
  totalClaimedFeeYAmount(): bigint;
  totalClaimedRewards(): bigint[];
  operator(): Address;
  lockReleasePoint(): bigint;
  feeOwner(): Address;
  owner(): Address;
  getBinArrayIndexesCoverage(): bigint[];
  getBinArrayKeysCoverage(programAddress: Address): Promise<Address[]>;
  version(): PositionVersion;
  width(): number;
}

interface CombinedPositionBinData {
  liquidityShares: bigint[];
  rewardInfos: UserRewardInfo[];
  feeInfos: UserFeeInfo[];
}

function combineBaseAndExtendedPositionBinData(
  base: PositionV2,
  extended: ExtendedPositionBinData[],
): CombinedPositionBinData {
  const combinedLiquidityShares = base.liquidityShares;
  const combinedRewardInfos = base.rewardInfos;
  const combinedFeeInfos = base.feeInfos;

  for (const binData of extended) {
    combinedLiquidityShares.push(binData.liquidityShare);
    combinedRewardInfos.push(binData.rewardInfo);
    combinedFeeInfos.push(binData.feeInfo);
  }

  return {
    liquidityShares: combinedLiquidityShares,
    rewardInfos: combinedRewardInfos,
    feeInfos: combinedFeeInfos,
  };
}

export function wrapPosition(key: Address, account: EncodedAccount): IPosition {
  const disc = account.data.subarray(0, 8);
  if (bytesEqual(disc, getAccountDiscriminator("positionV2"))) {
    const state = decodePositionV2(account).data;

    const extended = decodeExtendedPosition(
      state,
      account.data.subarray(8 + POSITION_MIN_SIZE),
    );

    const combinedPositionBinData = combineBaseAndExtendedPositionBinData(
      state,
      extended,
    );

    return new PositionV2Wrapper(key, state, extended, combinedPositionBinData);
  } else {
    throw new Error("Unknown position account");
  }
}

export class PositionV2Wrapper implements IPosition {
  constructor(
    public positionAddress: Address,
    public inner: PositionV2,
    public extended: ExtendedPositionBinData[],
    public combinedPositionBinData: CombinedPositionBinData,
  ) {}

  address(): Address {
    return this.positionAddress;
  }

  totalClaimedRewards(): bigint[] {
    return this.inner.totalClaimedRewards;
  }

  feeOwner(): Address {
    return this.inner.feeOwner;
  }

  lockReleasePoint(): bigint {
    return this.inner.lockReleasePoint;
  }

  operator(): Address {
    return this.inner.operator;
  }

  totalClaimedFeeYAmount(): bigint {
    return this.inner.totalClaimedFeeYAmount;
  }

  totalClaimedFeeXAmount(): bigint {
    return this.inner.totalClaimedFeeXAmount;
  }

  lbPair(): Address {
    return this.inner.lbPair;
  }

  lowerBinId(): number {
    return this.inner.lowerBinId;
  }

  upperBinId(): number {
    return this.inner.upperBinId;
  }

  liquidityShares(): bigint[] {
    return this.combinedPositionBinData.liquidityShares;
  }

  rewardInfos(): UserRewardInfo[] {
    return this.combinedPositionBinData.rewardInfos;
  }

  feeInfos(): UserFeeInfo[] {
    return this.combinedPositionBinData.feeInfos;
  }

  lastUpdatedAt(): bigint {
    return this.inner.lastUpdatedAt;
  }

  getBinArrayIndexesCoverage(): bigint[] {
    const isExtended = this.extended.length > 0;
    if (isExtended) {
      return getBinArrayIndexesCoverage(this.lowerBinId(), this.upperBinId());
    } else {
      const lowerBinArrayIndex = binIdToBinArrayIndex(this.lowerBinId());
      const upperBinArrayIndex = lowerBinArrayIndex + 1n;
      return [lowerBinArrayIndex, upperBinArrayIndex];
    }
  }

  getBinArrayKeysCoverage(programAddress: Address): Promise<Address[]> {
    return Promise.all(
      this.getBinArrayIndexesCoverage().map(
        async (index) =>
          (await deriveBinArray(this.lbPair(), index, programAddress))[0],
      ),
    );
  }

  version(): PositionVersion {
    return PositionVersion.V2;
  }

  owner(): Address {
    return this.inner.owner;
  }

  width(): number {
    return this.upperBinId() - this.lowerBinId() + 1;
  }
}
