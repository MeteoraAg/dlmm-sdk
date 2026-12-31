import {
  type AccountMeta,
  AccountRole,
  type Address,
  getAddressEncoder,
  getProgramDerivedAddress,
} from "@solana/kit";
import {
  BIN_ARRAY_BITMAP_SIZE,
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
  LbPair,
} from "../types";
import { deriveBinArray } from "./derive";
import { getBinArrayIndexesCoverage } from "./position";
import { TokenScale } from "./token2022";

function internalBitmapRange() {
  const lowerBinArrayIndex = -BIN_ARRAY_BITMAP_SIZE;
  const upperBinArrayIndex = BIN_ARRAY_BITMAP_SIZE - 1n;
  return [lowerBinArrayIndex, upperBinArrayIndex];
}

const INTERNAL_BITMAP_BITS = 1024;

function buildBitmapFromU64Arrays(u64Arrays: readonly bigint[]) {
  return u64Arrays.reduce(
    (bitmap, u64, i) => bitmap | (u64 << BigInt(i * 64)),
    0n,
  );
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

  const step = startIndex <= endIndex ? 1 : -1;
  for (let i = startIndex; i !== endIndex + step; i += step) {
    const binArrayOffset = Number(getBinArrayOffset(BigInt(i)));
    const bitmapOffset = Number(getBitmapOffset(BigInt(i)));
    const bitmapChunks =
      i > 0
        ? binArrayBitmapExtension.positiveBinArrayBitmap[bitmapOffset]
        : binArrayBitmapExtension.negativeBinArrayBitmap[bitmapOffset];
    if (testBit(buildBitmapFromU64Arrays(bitmapChunks), binArrayOffset)) {
      return i;
    }
  }

  return null;
}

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

  const index =
    binId > 0
      ? binId - lowerBinId
      : Number(MAX_BIN_ARRAY_SIZE) - (upperBinId - binId) - 1;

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
      const isNegative = startBinArrayIndex < 0n;
      let endBinArrayIndex: bigint;
      if (isNegative) {
        endBinArrayIndex = swapForY
          ? minBinArrayIndex
          : -BIN_ARRAY_BITMAP_SIZE - 1n;
      } else {
        endBinArrayIndex = swapForY ? BIN_ARRAY_BITMAP_SIZE : maxBinArrayIndex;
      }

      const binArrayIndex = findSetBit(
        Number(startBinArrayIndex),
        Number(endBinArrayIndex),
        binArrayBitmapExtension,
      );
      if (binArrayIndex !== null) {
        return BigInt(binArrayIndex);
      }

      // The search ends unless it was heading towards the internal bitmap
      if (isNegative === swapForY) {
        return null;
      }
      startBinArrayIndex = isNegative
        ? -BIN_ARRAY_BITMAP_SIZE
        : BIN_ARRAY_BITMAP_SIZE - 1n;
    } else {
      const offset = startBinArrayIndex + BIN_ARRAY_BITMAP_SIZE;
      const bitmap = buildBitmapFromU64Arrays(lbPairState.binArrayBitmap);

      if (swapForY) {
        const upperBitRange = BigInt(INTERNAL_BITMAP_BITS - 1) - offset;
        const croppedBitmap = bitmap << upperBitRange;

        const msb = mostSignificantBit(croppedBitmap, INTERNAL_BITMAP_BITS);

        if (msb !== null) {
          return startBinArrayIndex - BigInt(msb);
        } else {
          startBinArrayIndex = lowerBinArrayIndex - 1n;
        }
      } else {
        const croppedBitmap = bitmap >> offset;
        const lsb = leastSignificantBit(croppedBitmap, INTERNAL_BITMAP_BITS);
        if (lsb !== null) {
          return startBinArrayIndex + BigInt(lsb);
        } else {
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

  // Null when the cached bin arrays do not reach it, which gives a partial quote
  return (
    binArrays.find(
      (ba) => ba.account.index === nearestBinArrayIndexWithLiquidity,
    ) ?? null
  );
}

/** @deprecated Use `getBinArraysRequiredByPositionRange2`. This one always returns at least two bin arrays, which only the v1 liquidity instructions need. */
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

/** The bin arrays that cover a bin range. */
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

/** The index is `null` for a bin outside the array, which the return type leaves out. */
export function getBinIdIndexInBinArray(
  binId: number,
  lowerBinId: number,
  upperBinId: number,
): number {
  if (binId < lowerBinId || binId > upperBinId) {
    return null!;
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

/** `binArrayBitmapExtension` is `null` when no bin needs it, which the return type leaves out. */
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

  const binArrayAccountMetas: AccountMeta[] = binArrayPubkeys.map(
    (address) => ({ address, role: AccountRole.WRITABLE }),
  );

  return {
    binArrayAccountMetas,
    binArrayBitmapExtension: binArrayBitmapExtension!,
    binArrayIndexes: [...binArrayIndexes],
  };
}
