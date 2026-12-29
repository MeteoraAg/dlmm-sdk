import {
  AccountRole,
  type AccountMeta,
  type Address,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { binIdToBinArrayIndex } from "../binArray";
import { deriveBinArray } from "../derive";
import {
  DlmmRpc,
  ExtendedPositionBinData,
  LbPosition,
  POSITION_BIN_DATA_SIZE,
  POSITION_MIN_SIZE,
  PositionData,
  PositionV2,
} from "../../types";
import { DEFAULT_BIN_PER_POSITION, POSITION_MAX_LENGTH } from "../../constants";
import { getPositionBinDataDecoder } from "../../../generated";

export * from "./wrapper";

export function getBinArrayIndexesCoverage(
  lowerBinId: number,
  upperBinId: number,
) {
  const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
  const upperBinArrayIndex = binIdToBinArrayIndex(upperBinId);

  const binArrayIndexes: bigint[] = [];

  for (let i = lowerBinArrayIndex; i <= upperBinArrayIndex; i++) {
    binArrayIndexes.push(i);
  }

  return binArrayIndexes;
}

export async function getBinArrayKeysCoverage(
  lowerBinId: number,
  upperBinId: number,
  lbPair: Address,
  programAddress: Address,
): Promise<Address[]> {
  const binArrayIndexes = getBinArrayIndexesCoverage(lowerBinId, upperBinId);

  return Promise.all(
    binArrayIndexes.map(async (index) => {
      return (await deriveBinArray(lbPair, index, programAddress))[0];
    }),
  );
}

export async function getBinArrayAccountMetasCoverage(
  lowerBinId: number,
  upperBinId: number,
  lbPair: Address,
  programAddress: Address,
): Promise<AccountMeta[]> {
  return (
    await getBinArrayKeysCoverage(
      lowerBinId,
      upperBinId,
      lbPair,
      programAddress,
    )
  ).map((key) => {
    return {
      address: key,
      role: AccountRole.WRITABLE,
    };
  });
}

export function getPositionBinsWithLiquidity(position: PositionData) {
  return position.positionBinData.filter(
    (b) =>
      BigInt(b.positionLiquidity) !== 0n ||
      BigInt(b.positionFeeXAmount.toString()) !== 0n ||
      BigInt(b.positionFeeYAmount.toString()) !== 0n ||
      BigInt(b.positionRewardAmount[0].toString()) !== 0n ||
      BigInt(b.positionRewardAmount[1].toString()) !== 0n,
  );
}

export function getPositionLowerUpperBinIdWithLiquidity(
  position: PositionData,
): { lowerBinId: number; upperBinId: number } | null {
  const binWithLiquidity = getPositionBinsWithLiquidity(position);

  return binWithLiquidity.length > 0
    ? {
        lowerBinId: binWithLiquidity[0].binId,
        upperBinId: binWithLiquidity[binWithLiquidity.length - 1].binId,
      }
    : null;
}

export function isPositionNoFee(position: PositionData): boolean {
  return position.feeX === 0n && position.feeY === 0n;
}

export function isPositionNoReward(position: PositionData): boolean {
  return position.rewardOne === 0n && position.rewardTwo === 0n;
}

/**
 * Divides a range of bin IDs into chunks, each with a maximum length defined by POSITION_MAX_LENGTH,
 * and returns an array of objects representing the lower and upper bin IDs for each chunk.
 *
 * @param {number} minBinId - The starting bin ID of the range.
 * @param {number} maxBinId - The ending bin ID of the range.
 * @returns {{ lowerBinId: number; upperBinId: number }[]} An array of objects, each containing a
 *   'lowerBinId' and 'upperBinId', representing the range of bin IDs in each chunk.
 */

export function chunkBinRangeIntoExtendedPositions(
  minBinId: number,
  maxBinId: number,
): { lowerBinId: number; upperBinId: number }[] {
  const chunkedBinRange = [];

  for (
    let currentMinBinId = minBinId;
    currentMinBinId <= maxBinId;
    currentMinBinId += Number(POSITION_MAX_LENGTH)
  ) {
    const currentMaxBinId = Math.min(
      currentMinBinId + Number(POSITION_MAX_LENGTH) - 1,
      maxBinId,
    );

    chunkedBinRange.push({
      lowerBinId: currentMinBinId,
      upperBinId: currentMaxBinId,
    });
  }

  return chunkedBinRange;
}

/**
 * Divides a range of bin IDs into chunks, each with a length defined by DEFAULT_BIN_PER_POSITION,
 * and returns an array of objects representing the lower and upper bin IDs for each chunk.
 * Mainly used for chunking bin range to execute multiple add/remove liquidity, claim fee/reward
 *
 * @param {number} minBinId - The starting bin ID of the range.
 * @param {number} maxBinId - The ending bin ID of the range.
 * @returns {{ lowerBinId: number; upperBinId: number }[]} An array of objects, each containing a
 *   'lowerBinId' and 'upperBinId', representing the range of bin IDs in each chunk.
 */
export function chunkBinRange(
  minBinId: number,
  maxBinId: number,
  binPerChunk?: number,
): { lowerBinId: number; upperBinId: number }[] {
  const chunkedBinRange = [];
  let startBinId = minBinId;

  binPerChunk = binPerChunk ?? Number(DEFAULT_BIN_PER_POSITION);

  while (startBinId <= maxBinId) {
    const endBinId = Math.min(startBinId + binPerChunk - 1, maxBinId);

    chunkedBinRange.push({
      lowerBinId: startBinId,
      upperBinId: endBinId,
    });

    startBinId += binPerChunk;
  }

  return chunkedBinRange;
}

/**
 * Groups ascending bin IDs into chunks of up to DEFAULT_BIN_PER_POSITION bins that start and end at one of them.
 * No chunk covers a bin array that none of the bins is in, which may not exist.
 */
export function chunkBinIds(
  binIds: number[],
): { lowerBinId: number; upperBinId: number }[] {
  const chunkedBinRange: { lowerBinId: number; upperBinId: number }[] = [];

  for (const binId of binIds) {
    const chunk = chunkedBinRange[chunkedBinRange.length - 1];
    if (chunk && binId < chunk.lowerBinId + Number(DEFAULT_BIN_PER_POSITION)) {
      chunk.upperBinId = binId;
    } else {
      chunkedBinRange.push({ lowerBinId: binId, upperBinId: binId });
    }
  }

  return chunkedBinRange;
}

export function chunkPositionBinRange(
  position: LbPosition,
  minBinId: number,
  maxBinId: number,
) {
  const chunkedFeesAndRewards: {
    minBinId: number;
    maxBinId: number;
    amountX: bigint;
    amountY: bigint;
    feeXAmount: bigint;
    feeYAmount: bigint;
    rewardAmounts: bigint[];
  }[] = [];

  let totalAmountX = 0n;
  let totalAmountY = 0n;
  let totalFeeXAmount = 0n;
  let totalFeeYAmount = 0n;
  let totalRewardAmounts = [0n, 0n];
  let count = 0;

  for (let i = 0; i < position.positionData.positionBinData.length; i++) {
    const positionBinData = position.positionData.positionBinData[i];

    if (
      positionBinData.binId >= minBinId &&
      positionBinData.binId <= maxBinId
    ) {
      totalFeeXAmount += BigInt(positionBinData.positionFeeXAmount);
      totalFeeYAmount += BigInt(positionBinData.positionFeeYAmount);
      totalAmountX += BigInt(positionBinData.positionXAmount);
      totalAmountY += BigInt(positionBinData.positionYAmount);

      for (const [
        index,
        reward,
      ] of positionBinData.positionRewardAmount.entries()) {
        totalRewardAmounts[index] += BigInt(reward);
      }

      count++;
    }

    if (
      count === Number(DEFAULT_BIN_PER_POSITION) ||
      positionBinData.binId == maxBinId
    ) {
      chunkedFeesAndRewards.push({
        minBinId: positionBinData.binId - count + 1,
        maxBinId: positionBinData.binId,
        feeXAmount: totalFeeXAmount,
        feeYAmount: totalFeeYAmount,
        rewardAmounts: totalRewardAmounts,
        amountX: totalAmountX,
        amountY: totalAmountY,
      });

      totalFeeXAmount = 0n;
      totalFeeYAmount = 0n;
      totalAmountX = 0n;
      totalAmountY = 0n;
      totalRewardAmounts = [0n, 0n];

      count = 0;
    }
  }

  return chunkedFeesAndRewards;
}

export function calculatePositionSize(binCount: number) {
  const extraBinCount =
    binCount > Number(DEFAULT_BIN_PER_POSITION)
      ? binCount - Number(DEFAULT_BIN_PER_POSITION)
      : 0;
  return 8 + POSITION_MIN_SIZE + extraBinCount * POSITION_BIN_DATA_SIZE;
}

/**
 * Get the minimum balance required to pay for the rent exemption of a
 * position with the given bin count.
 *
 * @param rpc The RPC of the Solana node.
 * @param binCount The number of bins in the position.
 * @returns The minimum balance required to pay for the rent exemption.
 */
export function getPositionRentExemption(rpc: DlmmRpc, binCount: number) {
  const size = calculatePositionSize(binCount);
  return rpc.getMinimumBalanceForRentExemption(BigInt(size)).send();
}

/**
 * Calculate the minimum lamports required to expand a position to a given
 * width.
 *
 * The function takes into account the current width of the position and the
 * width to expand to. If the expanded width is less than or equal to the
 * default bin count per position, the function returns 0.
 *
 * @param currentMinBinId The current minimum bin ID of the position.
 * @param currentMaxBinId The current maximum bin ID of the position.
 * @param rpc The RPC of the Solana node.
 * @param binCountToExpand The number of bins to expand the position by.
 * @returns The minimum lamports required to expand the position to the given
 * width.
 */
export async function getPositionExpandRentExemption(
  currentMinBinId: number,
  currentMaxBinId: number,
  rpc: DlmmRpc,
  binCountToExpand: number,
) {
  const currentPositionWidth = currentMaxBinId - currentMinBinId + 1;
  const positionWidthAfterExpand = currentPositionWidth + binCountToExpand;
  if (positionWidthAfterExpand <= Number(DEFAULT_BIN_PER_POSITION)) {
    return 0n;
  } else {
    const binCountInExpandedBytes =
      positionWidthAfterExpand -
      Math.max(currentPositionWidth, Number(DEFAULT_BIN_PER_POSITION));
    const expandSize = binCountInExpandedBytes * POSITION_BIN_DATA_SIZE;
    const [minimumLamports, rentExemptionLamports] = await Promise.all([
      rpc.getMinimumBalanceForRentExemption(0n).send(),
      rpc.getMinimumBalanceForRentExemption(BigInt(expandSize)).send(),
    ]);

    return rentExemptionLamports - minimumLamports;
  }
}

/**
 * Calculate the number of extended bins in a position.
 *
 * @param minBinId The minimum bin ID of the position.
 * @param maxBinId The maximum bin ID of the position.
 * @returns The number of extended bins in the position. If the position width is
 * less than or equal to the default bin count per position, returns 0.
 */
export function getExtendedPositionBinCount(
  minBinId: number,
  maxBinId: number,
) {
  const width = maxBinId - minBinId + 1;
  const extended = width - Number(DEFAULT_BIN_PER_POSITION);

  return extended <= 0 ? 0 : extended;
}

/**
 * Decode the extended position data.
 *
 * @param base The base position with the base data.
 * @param bytes The buffer of bytes to decode.
 * @returns The decoded extended position data.
 */
export function decodeExtendedPosition(
  base: PositionV2,
  bytes: ReadonlyUint8Array,
): ExtendedPositionBinData[] {
  const width = base.upperBinId - base.lowerBinId + 1;
  const extendedWidth = width - Number(DEFAULT_BIN_PER_POSITION);

  const extendedPosition: ExtendedPositionBinData[] = [];

  for (let i = 0; i < extendedWidth; i++) {
    const offset = i * POSITION_BIN_DATA_SIZE;
    const data = bytes.subarray(offset, offset + POSITION_BIN_DATA_SIZE);
    const decodedPositionBinData = getPositionBinDataDecoder().decode(data);
    extendedPosition.push(decodedPositionBinData);
  }

  return extendedPosition;
}
