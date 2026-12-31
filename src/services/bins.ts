import {
  Address,
  assertAccountExists,
  type Base58EncodedBytes,
  type EncodedAccount,
  getBase58Decoder,
  getBase64Encoder,
  Instruction,
  type MaybeEncodedAccount,
  TransactionSigner,
} from "@solana/kit";
import { BIN_ARRAY_DEFAULT_VERSION, MAX_BIN_ARRAY_SIZE } from "../constants";
import type { DLMM } from "../dlmm";
import {
  BIN_ARRAY_DISCRIMINATOR,
  decodeBinArray,
  fetchLbPair,
  getBinArrayDecoder,
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
} from "../generated";
import { binArrayLbPairFilter } from "../helpers/accountFilters";
import { chunkedGetMultipleAccountInfos } from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  deriveBinArrayBitmapExtension,
  enumerateBins,
  findNextBinArrayIndexWithLiquidity,
  getBinArrayLowerUpperBinId,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { deriveBinArray } from "../helpers/derive";
import { isSupportLimitOrder } from "../helpers/lbPair";
import { TokenScale } from "../helpers/token2022";
import { range } from "../helpers/utils";
import { getBinMaxAmountOut } from "../math/bin";
import { getPriceOfBinByBinId } from "../math/price";
import {
  Bin,
  BinArray,
  BinArrayAccount,
  BinLiquidity,
  DlmmRpc,
  LbPair,
} from "../types";
import { fetchProgramAccounts } from "./pool";

function existingAccount(account: MaybeEncodedAccount): EncodedAccount {
  assertAccountExists(account);
  return account;
}

export async function getBinArrays(dlmm: DLMM): Promise<BinArrayAccount[]> {
  return fetchProgramAccounts(
    dlmm.rpc,
    dlmm.programAddress,
    "binArray",
    getBinArrayDecoder(),
    [binArrayLbPairFilter(dlmm.pubkey)],
  );
}

export async function getBinArrayForSwap(
  dlmm: DLMM,
  swapForY: boolean,
  count = 4,
): Promise<BinArrayAccount[]> {
  await dlmm.refetchStates();

  const binArraysPubkey = new Set<Address>();

  let shouldStop = false;
  let activeIdToLoop = dlmm.lbPair.activeId;

  while (!shouldStop) {
    const binArrayIndex = findNextBinArrayIndexWithLiquidity(
      swapForY,
      activeIdToLoop,
      dlmm.lbPair,
      dlmm.binArrayBitmapExtension?.account ?? null,
    );
    if (binArrayIndex === null) shouldStop = true;
    else {
      const [binArrayPubKey] = await deriveBinArray(
        dlmm.pubkey,
        binArrayIndex,
        dlmm.programAddress,
      );
      binArraysPubkey.add(binArrayPubKey);

      const [lowerBinId, upperBinId] =
        getBinArrayLowerUpperBinId(binArrayIndex);
      activeIdToLoop = swapForY
        ? Number(lowerBinId) - 1
        : Number(upperBinId) + 1;
    }

    if (binArraysPubkey.size === count) shouldStop = true;
  }

  const accountsToFetch = Array.from(binArraysPubkey);

  const binArraysAccInfoBuffer = await chunkedGetMultipleAccountInfos(
    dlmm.rpc,
    accountsToFetch,
  );

  const binArrays: BinArrayAccount[] = await Promise.all(
    binArraysAccInfoBuffer.map(async (accInfo, idx) => {
      const account = decodeBinArray(existingAccount(accInfo)).data;
      const publicKey = accountsToFetch[idx];
      return {
        account,
        publicKey,
      };
    }),
  );

  return binArrays;
}

export async function getBinsAroundActiveBin(
  dlmm: DLMM,
  numberOfBinsToTheLeft: number,
  numberOfBinsToTheRight: number,
): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
  const lowerBinId = dlmm.lbPair.activeId - numberOfBinsToTheLeft - 1;
  const upperBinId = dlmm.lbPair.activeId + numberOfBinsToTheRight + 1;

  const bins = await getBins(
    dlmm,
    dlmm.pubkey,
    lowerBinId,
    upperBinId,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
  );

  return { activeBin: dlmm.lbPair.activeId, bins };
}

export async function getBinsBetweenMinAndMaxPrice(
  dlmm: DLMM,
  minPrice: number,
  maxPrice: number,
): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
  const lowerBinId = dlmm.getBinIdFromPrice(minPrice, true) - 1;
  const upperBinId = dlmm.getBinIdFromPrice(maxPrice, false) + 1;

  const bins = await getBins(
    dlmm,
    dlmm.pubkey,
    lowerBinId,
    upperBinId,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
  );

  return { activeBin: dlmm.lbPair.activeId, bins };
}

export async function getBinsBetweenLowerAndUpperBound(
  dlmm: DLMM,
  lowerBinId: number,
  upperBinId: number,
  lowerBinArray?: BinArray,
  upperBinArray?: BinArray,
): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
  const bins = await getBins(
    dlmm,
    dlmm.pubkey,
    lowerBinId,
    upperBinId,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
    lowerBinArray,
    upperBinArray,
  );

  return { activeBin: dlmm.lbPair.activeId, bins };
}

export async function getActiveBin(dlmm: DLMM): Promise<BinLiquidity> {
  const { activeId } = (await fetchLbPair(dlmm.rpc, dlmm.pubkey)).data;
  const [activeBinState] = await getBins(
    dlmm,
    dlmm.pubkey,
    activeId,
    activeId,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
  );
  return activeBinState;
}

export async function initializeBinArrays(
  dlmm: DLMM,
  binArrayIndexes: bigint[],
  funder: TransactionSigner,
) {
  const ixs: Instruction[] = [];

  for (const idx of binArrayIndexes) {
    const [binArray] = await deriveBinArray(
      dlmm.pubkey,
      idx,
      dlmm.programAddress,
    );

    const [binArrayAccount] = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      binArray,
    ]);

    if (!binArrayAccount.exists) {
      const initBinArrayIx = getInitializeBinArrayInstruction(
        {
          binArray,
          funder,
          lbPair: dlmm.pubkey,
          index: idx,
        },
        { programAddress: dlmm.programAddress },
      );
      ixs.push(initBinArrayIx);
    }
  }

  return ixs;
}

export async function getMaxPriceInBinArrays(
  dlmm: DLMM,
  binArrayAccounts: BinArrayAccount[],
): Promise<string | null> {
  const supportLimitOrder = isSupportLimitOrder(dlmm.lbPair);
  let maxBinId: number | null = null;
  for (const { account } of binArrayAccounts) {
    const [lowerBinId] = getBinArrayLowerUpperBinId(account.index);
    account.bins.forEach((bin, i) => {
      const binId = lowerBinId + i;
      if (
        getBinMaxAmountOut(bin, false, supportLimitOrder) !== 0n &&
        (maxBinId === null || binId > maxBinId)
      ) {
        maxBinId = binId;
      }
    });
  }

  if (maxBinId === null) return null;

  return dlmm.fromPricePerLamport(
    Number(getPriceOfBinByBinId(maxBinId, dlmm.lbPair.binStep)),
  );
}

/** Private static method */
export async function fetchBinArrays(
  rpc: DlmmRpc,
  programAddress: Address,
  lbPairPubkey: Address,
): Promise<Array<BinArrayAccount>> {
  const accounts = await rpc
    .getProgramAccounts(programAddress, {
      encoding: "base64",
      filters: [
        {
          memcmp: {
            offset: 0n,
            bytes: getBase58Decoder().decode(
              BIN_ARRAY_DISCRIMINATOR,
            ) as Base58EncodedBytes,
            encoding: "base58",
          },
        },
        binArrayLbPairFilter(lbPairPubkey),
      ],
    })
    .send();

  return accounts.map(({ pubkey, account }) => ({
    publicKey: pubkey,
    account: getBinArrayDecoder().decode(
      getBase64Encoder().encode(account.data[0]),
    ),
  }));
}

export async function getBinsInRange(
  lbPairKey: Address,
  lbPair: LbPair,
  lowerBinId: number,
  upperBinId: number,
  baseTokenDecimal: number,
  quoteTokenDecimal: number,
  binArrayMap: Map<String, BinArray>,
  programAddress: Address,
  tokenScale: TokenScale,
): Promise<BinLiquidity[]> {
  const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
  const upperBinArrayIndex = binIdToBinArrayIndex(upperBinId);

  let bins: BinLiquidity[] = [];

  for (
    let binArrayIndex = Number(lowerBinArrayIndex);
    binArrayIndex <= Number(upperBinArrayIndex);
    binArrayIndex++
  ) {
    const binArrayIndexBN = BigInt(binArrayIndex);
    const binArrayKey = (
      await deriveBinArray(lbPairKey, binArrayIndexBN, programAddress)
    )[0];

    const [lowerBinIdForBinArray] = getBinArrayLowerUpperBinId(binArrayIndexBN);

    const binArray = binArrayMap.get(binArrayKey);

    for (let i = 0; i < Number(MAX_BIN_ARRAY_SIZE); i++) {
      const binId = lowerBinIdForBinArray + i;

      if (binId >= lowerBinId && binId <= upperBinId) {
        if (!binArray) {
          bins.push(
            BinLiquidity.empty(
              binId,
              lbPair.binStep,
              baseTokenDecimal,
              quoteTokenDecimal,
              BIN_ARRAY_DEFAULT_VERSION,
              tokenScale,
            ),
          );
        } else {
          const bin = binArray.bins[i];

          bins.push(
            BinLiquidity.fromBin(
              bin,
              binId,
              lbPair.binStep,
              baseTokenDecimal,
              quoteTokenDecimal,
              binArray.version,
              lbPair,
              tokenScale,
            ),
          );
        }
      }
    }
  }

  return bins;
}

export async function getBins(
  dlmm: DLMM,
  lbPairPubKey: Address,
  lowerBinId: number,
  upperBinId: number,
  baseTokenDecimal: number,
  quoteTokenDecimal: number,
  lowerBinArray?: BinArray,
  upperBinArray?: BinArray,
) {
  const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
  const upperBinArrayIndex = binIdToBinArrayIndex(upperBinId);

  const hasCachedLowerBinArray = lowerBinArray != null;
  const hasCachedUpperBinArray = upperBinArray != null;
  const isSingleBinArray = lowerBinArrayIndex === upperBinArrayIndex;

  const lowerBinArrayIndexOffset = hasCachedLowerBinArray ? 1 : 0;
  const upperBinArrayIndexOffset = hasCachedUpperBinArray ? -1 : 0;

  const binArrayPubkeys = await Promise.all(
    range(
      Number(lowerBinArrayIndex) + lowerBinArrayIndexOffset,
      Number(upperBinArrayIndex) + upperBinArrayIndexOffset,
      async (i) =>
        (await deriveBinArray(lbPairPubKey, BigInt(i), dlmm.programAddress))[0],
    ),
  );
  const fetchedBinArrays =
    binArrayPubkeys.length !== 0
      ? (await chunkedGetMultipleAccountInfos(dlmm.rpc, binArrayPubkeys)).map(
          (account) => (account.exists ? decodeBinArray(account).data : null),
        )
      : [];
  const binArrays = [
    ...(hasCachedLowerBinArray ? [lowerBinArray] : []),
    ...fetchedBinArrays,
    ...(hasCachedUpperBinArray && !(isSingleBinArray && hasCachedLowerBinArray)
      ? [upperBinArray]
      : []),
  ];

  const binsById = new Map(
    binArrays
      .filter((x) => x != null)
      .flatMap(({ bins, index }) => {
        const [lowerBinId] = getBinArrayLowerUpperBinId(index);
        return bins.map((b, i) => [lowerBinId + i, b] as [number, Bin]);
      }),
  );
  const version = binArrays.find((binArray) => binArray != null)?.version ?? 1;

  return Array.from(
    enumerateBins(
      binsById,
      lowerBinId,
      upperBinId,
      dlmm.lbPair.binStep,
      baseTokenDecimal,
      quoteTokenDecimal,
      version,
      dlmm.lbPair,
      getTokenScale(dlmm),
    ),
  );
}

export async function binArraysToBeCreate(
  dlmm: DLMM,
  lowerBinArrayIndex: bigint,
  upperBinArrayIndex: bigint,
) {
  const binArrayIndexes: bigint[] = Array.from(
    { length: Number(upperBinArrayIndex - lowerBinArrayIndex) + 1 },
    (_, index) => index + Number(lowerBinArrayIndex),
  ).map((idx) => BigInt(idx));

  const binArrays: Address[] = [];
  for (const idx of binArrayIndexes) {
    const [binArrayPubKey] = await deriveBinArray(
      dlmm.pubkey,
      idx,
      dlmm.programAddress,
    );
    binArrays.push(binArrayPubKey);
  }

  const binArrayAccounts = await chunkedGetMultipleAccountInfos(
    dlmm.rpc,
    binArrays,
  );

  return binArrays.filter((_, index) => !binArrayAccounts[index]?.exists);
}

export async function createBinArraysIfNeeded(
  dlmm: DLMM,
  binArrayIndexes: bigint[],
  funder: TransactionSigner,
): Promise<Instruction[]> {
  const ixs: Instruction[] = [];

  if (binArrayIndexes.some(isOverflowDefaultBinArrayBitmap)) {
    const [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
      dlmm.pubkey,
      dlmm.programAddress,
    );
    const [bitmapAccount] = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      binArrayBitmapExtension,
    ]);

    if (!bitmapAccount.exists) {
      ixs.push(
        getInitializeBinArrayBitmapExtensionInstruction(
          { binArrayBitmapExtension, funder, lbPair: dlmm.pubkey },
          { programAddress: dlmm.programAddress },
        ),
      );
    }
  }

  for (const idx of binArrayIndexes) {
    const [binArrayKey] = await deriveBinArray(
      dlmm.pubkey,
      idx,
      dlmm.programAddress,
    );
    const [binArrayAccount] = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      binArrayKey,
    ]);

    if (!binArrayAccount.exists) {
      ixs.push(
        getInitializeBinArrayInstruction(
          {
            binArray: binArrayKey,
            funder,
            lbPair: dlmm.pubkey,
            index: idx,
          },
          { programAddress: dlmm.programAddress },
        ),
      );
    }
  }
  return ixs;
}

export function getTokenScale(dlmm: DLMM): TokenScale {
  return TokenScale.fromMints(
    dlmm.tokenX.mint,
    dlmm.tokenY.mint,
    Number(dlmm.clock.unixTimestamp),
  );
}
