import {
  type AccountMeta,
  AccountRole,
  type Address,
  getAddressEncoder,
  getProgramDerivedAddress,
} from "@solana/kit";
import {
  BIN_ARRAY_BITMAP_SIZE,
  DEFAULT_ADDRESS,
  DEFAULT_BIN_PER_POSITION,
  EXTENSION_BINARRAY_BITMAP_SIZE,
  MAX_BIN_ARRAY_SIZE,
} from "../constants";
import { getPositionCount } from "../math/binDistribution";
import {
  Bin,
  BinArray,
  BinArrayAccount,
  BinArrayBitmapExtension,
  BinLiquidity,
  BitmapType,
  LbPair,
  RewardInfo,
} from "../types";
import { deriveBinArray } from "./derive";
import { getBinArrayIndexesCoverage } from "./position";
import { TokenScale } from "./token2022";

/** private */
function internalBitmapRange() {
  const lowerBinArrayIndex = -BIN_ARRAY_BITMAP_SIZE;
  const upperBinArrayIndex = BIN_ARRAY_BITMAP_SIZE - 1n;
  return [lowerBinArrayIndex, upperBinArrayIndex];
}

function buildBitmapFromU64Arrays(
  u64Arrays: readonly bigint[],
  type: BitmapType,
) {
  return u64Arrays.reduce(
    (bitmap, u64, i) => bitmap | (u64 << BigInt(i * 64)),
    0n,
  );
}

function bitmapTypeDetail(type: BitmapType) {
  if (type == BitmapType.U1024) {
    return {
      bits: 1024,
      bytes: 1024 / 8,
    };
  } else {
    return {
      bits: 512,
      bytes: 512 / 8,
    };
  }
}

function testBit(number: bigint, bit: number) {
  return ((number >> BigInt(bit)) & 1n) === 1n;
}

function mostSignificantBit(number: bigint, bitLength: number) {
  const highestIndex = bitLength - 1;
  if (number === 0n) {
    return null;
  }

  for (let i = highestIndex; i >= 0; i--) {
    if (testBit(number, i)) {
      return highestIndex - i;
    }
  }
  return null;
}

function leastSignificantBit(number: bigint, bitLength: number) {
  if (number === 0n) {
    return null;
  }
  for (let i = 0; i < bitLength; i++) {
    if (testBit(number, i)) {
      return i;
    }
  }
  return null;
}

function extensionBitmapRange() {
  return [
    -BIN_ARRAY_BITMAP_SIZE * (EXTENSION_BINARRAY_BITMAP_SIZE + 1n),
    BIN_ARRAY_BITMAP_SIZE * (EXTENSION_BINARRAY_BITMAP_SIZE + 1n) - 1n,
  ];
}

function findSetBit(
  startIndex: number,
  endIndex: number,
  binArrayBitmapExtension: BinArrayBitmapExtension,
): number | null {
  const getBinArrayOffset = (binArrayIndex: bigint) => {
    return binArrayIndex > 0n
      ? binArrayIndex % BIN_ARRAY_BITMAP_SIZE
      : -(binArrayIndex + 1n) % BIN_ARRAY_BITMAP_SIZE;
  };

  const getBitmapOffset = (binArrayIndex: bigint) => {
    return binArrayIndex > 0n
      ? binArrayIndex / BIN_ARRAY_BITMAP_SIZE - 1n
      : -(binArrayIndex + 1n) / BIN_ARRAY_BITMAP_SIZE - 1n;
  };

  if (startIndex <= endIndex) {
    for (let i = startIndex; i <= endIndex; i++) {
      const binArrayOffset = Number(getBinArrayOffset(BigInt(i)));
      const bitmapOffset = Number(getBitmapOffset(BigInt(i)));
      const bitmapChunks =
        i > 0
          ? binArrayBitmapExtension.positiveBinArrayBitmap[bitmapOffset]
          : binArrayBitmapExtension.negativeBinArrayBitmap[bitmapOffset];
      const bitmap = buildBitmapFromU64Arrays(bitmapChunks, BitmapType.U512);
      if (testBit(bitmap, binArrayOffset)) {
        return i;
      }
    }
  } else {
    for (let i = startIndex; i >= endIndex; i--) {
      const binArrayOffset = Number(getBinArrayOffset(BigInt(i)));
      const bitmapOffset = Number(getBitmapOffset(BigInt(i)));
      const bitmapChunks =
        i > 0
          ? binArrayBitmapExtension.positiveBinArrayBitmap[bitmapOffset]
          : binArrayBitmapExtension.negativeBinArrayBitmap[bitmapOffset];
      const bitmap = buildBitmapFromU64Arrays(bitmapChunks, BitmapType.U512);
      if (testBit(bitmap, binArrayOffset)) {
        return i;
      }
    }
  }

  return null;
}
/** private */

export function isOverflowDefaultBinArrayBitmap(binArrayIndex: bigint) {
  const [minBinArrayIndex, maxBinArrayIndex] = internalBitmapRange();
  return binArrayIndex > maxBinArrayIndex || binArrayIndex < minBinArrayIndex;
}

export function deriveBinArrayBitmapExtension(
  lbPair: Address,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: ["bitmap", getAddressEncoder().encode(lbPair)],
  });
}

export function binIdToBinArrayIndex(binId: number): bigint {
  const binIdBigInt = BigInt(binId);
  const idx = binIdBigInt / MAX_BIN_ARRAY_SIZE;
  const mod = binIdBigInt % MAX_BIN_ARRAY_SIZE;
  return binIdBigInt < 0n && mod !== 0n ? idx - 1n : idx;
}

export function getBinArrayLowerUpperBinId(binArrayIndex: bigint) {
  const lowerBinId = binArrayIndex * MAX_BIN_ARRAY_SIZE;
  const upperBinId = lowerBinId + MAX_BIN_ARRAY_SIZE - 1n;

  return [Number(lowerBinId), Number(upperBinId)];
}

export function isBinIdWithinBinArray(activeId: number, binArrayIndex: bigint) {
  const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(binArrayIndex);
  return activeId >= lowerBinId && activeId <= upperBinId;
}

export function getBinFromBinArray(binId: number, binArray: BinArray): Bin {
  const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(binArray.index);

  let index = 0;
  if (binId > 0) {
    index = binId - lowerBinId;
  } else {
    const delta = upperBinId - binId;
    index = Number(MAX_BIN_ARRAY_SIZE) - delta - 1;
  }

  return binArray.bins[index];
}

export function findNextBinArrayIndexWithLiquidity(
  swapForY: boolean,
  activeId: number,
  lbPairState: LbPair,
  binArrayBitmapExtension: BinArrayBitmapExtension | null,
): bigint | null {
  const [lowerBinArrayIndex, upperBinArrayIndex] = internalBitmapRange();
  let startBinArrayIndex = binIdToBinArrayIndex(activeId);

  while (true) {
    if (isOverflowDefaultBinArrayBitmap(startBinArrayIndex)) {
      if (binArrayBitmapExtension === null) {
        return null;
      }
      // When bin array index is negative, the MSB is smallest bin array index.

      const [minBinArrayIndex, maxBinArrayIndex] = extensionBitmapRange();

      if (startBinArrayIndex < 0n) {
        if (swapForY) {
          const binArrayIndex = findSetBit(
            Number(startBinArrayIndex),
            Number(minBinArrayIndex),
            binArrayBitmapExtension,
          );

          if (binArrayIndex !== null) {
            return BigInt(binArrayIndex);
          } else {
            return null;
          }
        } else {
          const binArrayIndex = findSetBit(
            Number(startBinArrayIndex),
            Number(-BIN_ARRAY_BITMAP_SIZE - 1n),
            binArrayBitmapExtension,
          );

          if (binArrayIndex !== null) {
            return BigInt(binArrayIndex);
          } else {
            // Move to internal bitmap
            startBinArrayIndex = -BIN_ARRAY_BITMAP_SIZE;
          }
        }
      } else {
        if (swapForY) {
          const binArrayIndex = findSetBit(
            Number(startBinArrayIndex),
            Number(BIN_ARRAY_BITMAP_SIZE),
            binArrayBitmapExtension,
          );

          if (binArrayIndex !== null) {
            return BigInt(binArrayIndex);
          } else {
            // Move to internal bitmap
            startBinArrayIndex = BIN_ARRAY_BITMAP_SIZE - 1n;
          }
        } else {
          const binArrayIndex = findSetBit(
            Number(startBinArrayIndex),
            Number(maxBinArrayIndex),
            binArrayBitmapExtension,
          );

          if (binArrayIndex !== null) {
            return BigInt(binArrayIndex);
          } else {
            return null;
          }
        }
      }
    } else {
      // Internal bitmap
      const bitmapType = BitmapType.U1024;
      const bitmapDetail = bitmapTypeDetail(bitmapType);
      const offset = startBinArrayIndex + BIN_ARRAY_BITMAP_SIZE;

      const bitmap = buildBitmapFromU64Arrays(
        lbPairState.binArrayBitmap,
        bitmapType,
      );

      if (swapForY) {
        const upperBitRange = BigInt(bitmapDetail.bits - 1) - offset;
        const croppedBitmap = bitmap << upperBitRange;

        const msb = mostSignificantBit(croppedBitmap, bitmapDetail.bits);

        if (msb !== null) {
          return startBinArrayIndex - BigInt(msb);
        } else {
          // Move to extension
          startBinArrayIndex = lowerBinArrayIndex - 1n;
        }
      } else {
        const lowerBitRange = offset;
        const croppedBitmap = bitmap >> lowerBitRange;
        const lsb = leastSignificantBit(croppedBitmap, bitmapDetail.bits);
        if (lsb !== null) {
          return startBinArrayIndex + BigInt(lsb);
        } else {
          // Move to extension
          startBinArrayIndex = upperBinArrayIndex + 1n;
        }
      }
    }
  }
}

export function findNextBinArrayWithLiquidity(
  swapForY: boolean,
  activeBinId: number,
  lbPairState: LbPair,
  binArrayBitmapExtension: BinArrayBitmapExtension | null,
  binArrays: BinArrayAccount[],
): BinArrayAccount | null {
  const nearestBinArrayIndexWithLiquidity = findNextBinArrayIndexWithLiquidity(
    swapForY,
    activeBinId,
    lbPairState,
    binArrayBitmapExtension,
  );

  if (nearestBinArrayIndexWithLiquidity == null) {
    return null;
  }

  const binArrayAccount = binArrays.find(
    (ba) => ba.account.index === nearestBinArrayIndexWithLiquidity,
  );
  if (!binArrayAccount) {
    // Cached bin array couldn't cover more bins, partial quoted.
    return null;
  }

  return binArrayAccount;
}

/**
 * @deprecated Use `getBinArraysRequiredByPositionRange2` instead, unless you're manually constructing a transaction for v1 liquidity related endpoint such as addLiquidity, removeLiquidity, claimFee, etc.
 * Retrieves the bin arrays required to initialize multiple positions in continuous range.
 *
 * @param {Address} pair - The address of the pair.
 * @param {number} fromBinId - The starting bin ID.
 * @param {number} toBinId - The ending bin ID.
 * @return {[{key: Address, index: bigint }]} An array of bin arrays required for the given position range.
 */
export async function getBinArraysRequiredByPositionRange(
  pair: Address,
  fromBinId: number,
  toBinId: number,
  programAddress: Address,
): Promise<{ key: Address; index: bigint }[]> {
  const [minBinId, maxBinId] =
    fromBinId < toBinId ? [fromBinId, toBinId] : [toBinId, fromBinId];

  const positionCount = getPositionCount(minBinId, maxBinId);
  const binArrays = new Map<Address, bigint>();

  for (let i = 0; i < positionCount; i++) {
    const lowerBinId = minBinId + Number(DEFAULT_BIN_PER_POSITION) * i;

    const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
    const upperBinArrayIndex = lowerBinArrayIndex + 1n;

    const [lowerBinArray] = await deriveBinArray(
      pair,
      lowerBinArrayIndex,
      programAddress,
    );
    const [upperBinArray] = await deriveBinArray(
      pair,
      upperBinArrayIndex,
      programAddress,
    );

    binArrays.set(lowerBinArray, lowerBinArrayIndex);
    binArrays.set(upperBinArray, upperBinArrayIndex);
  }

  return Array.from(binArrays, ([key, index]) => ({
    key,
    index,
  }));
}

/**
 * Retrieves the bin arrays required to initialize multiple positions in continuous range.
 *
 * @param {Address} pair - The address of the pair.
 * @param {number} fromBinId - The starting bin ID.
 * @param {number} toBinId - The ending bin ID.
 * @return {[{key: Address, index: bigint }]} An array of bin arrays required for the given position range.
 */
export async function getBinArraysRequiredByPositionRange2(
  pair: Address,
  fromBinId: number,
  toBinId: number,
  programAddress: Address,
): Promise<{ key: Address; index: bigint }[]> {
  const [minBinId, maxBinId] =
    fromBinId < toBinId ? [fromBinId, toBinId] : [toBinId, fromBinId];

  const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);

  return Promise.all(
    binArrayIndexes.map(async (index) => {
      const [binArrayPubkey] = await deriveBinArray(
        pair,
        index,
        programAddress,
      );
      return {
        key: binArrayPubkey,
        index,
      };
    }),
  );
}

export function* enumerateBins(
  binsById: Map<number, Bin>,
  lowerBinId: number,
  upperBinId: number,
  binStep: number,
  baseTokenDecimal: number,
  quoteTokenDecimal: number,
  version: number,
  lbPair: LbPair,
  tokenScale: TokenScale,
) {
  for (
    let currentBinId = lowerBinId;
    currentBinId <= upperBinId;
    currentBinId++
  ) {
    const bin = binsById.get(currentBinId);
    if (bin != null) {
      yield BinLiquidity.fromBin(
        bin,
        currentBinId,
        binStep,
        baseTokenDecimal,
        quoteTokenDecimal,
        version,
        lbPair,
        tokenScale,
      );
    } else {
      yield BinLiquidity.empty(
        currentBinId,
        binStep,
        baseTokenDecimal,
        quoteTokenDecimal,
        version,
        tokenScale,
      );
    }
  }
}

function isRewardInitialized(reward: RewardInfo) {
  return reward.mint !== DEFAULT_ADDRESS;
}

export function getBinIdIndexInBinArray(
  binId: number,
  lowerBinId: number,
  upperBinId: number,
) {
  if (binId < lowerBinId || binId > upperBinId) {
    return null;
  }
  return binId - lowerBinId;
}

export function binDeltaToMinMaxBinId(binDelta: number, activeBinId: number) {
  const minBinId = activeBinId - binDelta;
  const maxBinId = minBinId + binDelta * 2;
  return {
    minBinId,
    maxBinId,
  };
}

export function decodeRewardPerTokenStored(bin: Bin) {
  const rewardPerTokenStored0 =
    bin.fulfilledOrderAmountX | (bin.fulfilledOrderAmountY << 64n);

  const rewardPerTokenStored1 =
    bin.limitOrderFeeAskSide | (bin.limitOrderFeeBidSide << 64n);

  return [rewardPerTokenStored0, rewardPerTokenStored1];
}

export async function getBinArrayInfoForNonContiguousBinIds(
  binIds: number[],
  programAddress: Address,
  lbPair: Address,
) {
  let binArrayBitmapExtension: Address | null = null;
  const binArrayIndexes = new Set<bigint>();

  for (const binId of binIds) {
    const binArrayIndex = binIdToBinArrayIndex(binId);
    if (
      isOverflowDefaultBinArrayBitmap(binArrayIndex) &&
      binArrayBitmapExtension === null
    ) {
      binArrayBitmapExtension = (
        await deriveBinArrayBitmapExtension(lbPair, programAddress)
      )[0];
    }
    binArrayIndexes.add(binArrayIndex);
  }

  const binArrayPubkeys = await Promise.all(
    [...binArrayIndexes].map(
      async (idx) => (await deriveBinArray(lbPair, idx, programAddress))[0],
    ),
  );

  const binArrayAccountMetas: AccountMeta[] = binArrayPubkeys.map((pubkey) => {
    return {
      address: pubkey,
      role: AccountRole.WRITABLE,
    };
  });

  return {
    binArrayAccountMetas,
    binArrayBitmapExtension,
    binArrayIndexes: [...binArrayIndexes],
  };
}
