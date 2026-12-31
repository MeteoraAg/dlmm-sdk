import { Address, Instruction, TransactionSigner } from "@solana/kit";
import type { DLMM } from "../dlmm";
import {
  decodeBinArray,
  getGoToABinInstruction,
  getInitializeBinArrayBitmapExtensionInstruction,
  getSwap2Instruction,
  getSwapExactOut2Instruction,
  getSwapWithPriceImpact2Instruction,
} from "../generated";
import { chunkedGetMultipleAccountInfos } from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  findNextBinArrayIndexWithLiquidity,
  getBinArrayLowerUpperBinId,
} from "../helpers/binArray";
import { deriveBinArray } from "../helpers/derive";
import { isSupportLimitOrder } from "../helpers/lbPair";
import { getPricePerLamport } from "../math/price";
import {
  BinArray,
  MEMO_PROGRAM_ID,
  SwapExactOutParams,
  SwapParams,
  SwapWithPriceImpactParams,
} from "../types";
import {
  getBitmapExtension,
  getEventAccounts,
  getTokenAccounts,
  prepareUserTokens,
  toWritable,
  withRemainingAccounts,
} from "./common";

async function prepareSwap(
  dlmm: DLMM,
  {
    inToken,
    lbPair,
    user,
    binArraysPubkey,
  }: Pick<SwapParams, "inToken" | "lbPair" | "user" | "binArraysPubkey">,
  maxInAmount: bigint,
) {
  const swapForY = inToken === dlmm.tokenX.publicKey;
  const [tokenIn, tokenOut] = swapForY
    ? [dlmm.tokenX, dlmm.tokenY]
    : [dlmm.tokenY, dlmm.tokenX];

  const {
    userTokens: [userTokenIn, userTokenOut],
    preInstructions,
    postInstructions,
  } = await prepareUserTokens(dlmm, user, [
    { token: tokenIn, wrapAmount: maxInAmount },
    { token: tokenOut },
  ]);
  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(
      user.address,
      swapForY ? "toPool" : "fromPool",
      swapForY ? "fromPool" : "toPool",
    );

  return {
    accounts: {
      lbPair,
      ...getTokenAccounts(dlmm),
      user,
      userTokenIn,
      userTokenOut,
      binArrayBitmapExtension: dlmm.binArrayBitmapExtension?.publicKey,
      oracle: dlmm.lbPair.oracle,
      memoProgram: MEMO_PROGRAM_ID,
      ...(await getEventAccounts(dlmm)),
      remainingAccountsInfo: { slices },
    },
    toInstructions: (swapInstruction: Instruction) => [
      ...preInstructions,
      withRemainingAccounts(swapInstruction, [
        ...transferHookAccounts,
        ...binArraysPubkey.map(toWritable),
      ]),
      ...postInstructions,
    ],
  };
}

export async function swapExactOut(
  dlmm: DLMM,
  params: SwapExactOutParams,
): Promise<{ instructions: Instruction[] }> {
  const { outAmount, maxInAmount } = params;
  const { accounts, toInstructions } = await prepareSwap(
    dlmm,
    params,
    maxInAmount,
  );

  return {
    instructions: toInstructions(
      getSwapExactOut2Instruction(
        { ...accounts, maxInAmount, outAmount },
        { programAddress: dlmm.programAddress },
      ),
    ),
  };
}

export async function swapWithPriceImpact(
  dlmm: DLMM,
  params: SwapWithPriceImpactParams,
): Promise<{ instructions: Instruction[] }> {
  const { inAmount, priceImpact } = params;
  const { accounts, toInstructions } = await prepareSwap(
    dlmm,
    params,
    inAmount,
  );

  return {
    instructions: toInstructions(
      getSwapWithPriceImpact2Instruction(
        {
          ...accounts,
          amountIn: inAmount,
          activeId: dlmm.lbPair.activeId,
          maxPriceImpactBps: priceImpact,
        },
        { programAddress: dlmm.programAddress },
      ),
    ),
  };
}

export async function swap(
  dlmm: DLMM,
  params: SwapParams,
): Promise<{ instructions: Instruction[] }> {
  const { inAmount, minOutAmount } = params;
  const { accounts, toInstructions } = await prepareSwap(
    dlmm,
    params,
    inAmount,
  );

  return {
    instructions: toInstructions(
      getSwap2Instruction(
        { ...accounts, amountIn: inAmount, minAmountOut: minOutAmount },
        { programAddress: dlmm.programAddress },
      ),
    ),
  };
}

export async function canSyncWithMarketPrice(
  dlmm: DLMM,
  marketPrice: number,
  activeBinId: number,
): Promise<boolean> {
  const marketPriceBinId = dlmm.getBinIdFromPrice(
    Number(
      getPricePerLamport(
        dlmm.tokenX.mint.data.decimals,
        dlmm.tokenY.mint.data.decimals,
        marketPrice,
      ),
    ),
    false,
  );

  if (marketPriceBinId === activeBinId) return true;

  const { minBinId, maxBinId } = dlmm.lbPair.parameters;
  if (marketPriceBinId < minBinId || marketPriceBinId > maxBinId) {
    return false;
  }

  const bitmapExtension = dlmm.binArrayBitmapExtension?.account ?? null;
  const hasLiquidityBit = (binArrayIndex: bigint) =>
    findNextBinArrayIndexWithLiquidity(
      false,
      getBinArrayLowerUpperBinId(binArrayIndex)[0],
      dlmm.lbPair,
      bitmapExtension,
    ) === binArrayIndex;

  const supportLimitOrder = isSupportLimitOrder(dlmm.lbPair);
  const isZeroLiquidityInRange = (
    binArray: BinArray,
    fromBinId: number,
    toBinId: number,
  ) => {
    const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(binArray.index);
    const startBinId =
      fromBinId > toBinId ? Math.max(toBinId, lowerBinId) : fromBinId;
    const endBinId =
      fromBinId > toBinId ? fromBinId : Math.min(toBinId, upperBinId);

    for (let binId = startBinId; binId <= endBinId; binId++) {
      const bin = binArray.bins[binId - lowerBinId];
      if (
        bin.liquiditySupply !== 0n ||
        (supportLimitOrder &&
          (bin.openOrderAmount !== 0n ||
            bin.processedOrderRemainingAmount !== 0n))
      ) {
        return false;
      }
    }
    return true;
  };

  const fromBinArrayIndex = binIdToBinArrayIndex(activeBinId);
  const toBinArrayIndex = binIdToBinArrayIndex(marketPriceBinId);

  const binArrayIndexesToCheck = [fromBinArrayIndex, toBinArrayIndex].filter(
    (index, i, indexes) =>
      indexes.indexOf(index) === i && hasLiquidityBit(index),
  );
  const binArrayPubkeys = await Promise.all(
    binArrayIndexesToCheck.map(
      async (index) =>
        (await deriveBinArray(dlmm.pubkey, index, dlmm.programAddress))[0],
    ),
  );
  const binArrayAccounts = binArrayPubkeys.length
    ? await chunkedGetMultipleAccountInfos(dlmm.rpc, binArrayPubkeys)
    : [];

  for (const [i, index] of binArrayIndexesToCheck.entries()) {
    const account = binArrayAccounts[i];
    if (!account?.exists) return false;
    if (
      !isZeroLiquidityInRange(
        decodeBinArray(account).data,
        index === fromBinArrayIndex ? activeBinId : marketPriceBinId,
        index === fromBinArrayIndex ? marketPriceBinId : activeBinId,
      )
    ) {
      return false;
    }
  }

  const [startBinArrayIndex, endBinArrayIndex] =
    marketPriceBinId > activeBinId
      ? [fromBinArrayIndex + 1n, toBinArrayIndex - 1n]
      : [toBinArrayIndex + 1n, fromBinArrayIndex - 1n];

  if (startBinArrayIndex <= endBinArrayIndex) {
    const nextBinArrayIndex = findNextBinArrayIndexWithLiquidity(
      false,
      getBinArrayLowerUpperBinId(startBinArrayIndex)[0],
      dlmm.lbPair,
      bitmapExtension,
    );
    if (nextBinArrayIndex !== null && nextBinArrayIndex <= endBinArrayIndex) {
      return false;
    }
  }

  return true;
}

export async function syncWithMarketPrice(
  dlmm: DLMM,
  marketPrice: number,
  owner: TransactionSigner,
) {
  const marketPriceBinId = dlmm.getBinIdFromPrice(
    Number(
      getPricePerLamport(
        dlmm.tokenX.mint.data.decimals,
        dlmm.tokenY.mint.data.decimals,
        marketPrice,
      ),
    ),
    false,
  );
  const activeBin = await dlmm.getActiveBin();
  const activeBinId = activeBin.binId;

  const fromBinArrayIndex = binIdToBinArrayIndex(activeBinId);
  const toBinArrayIndex = binIdToBinArrayIndex(marketPriceBinId);

  const binArrayBitMapExtensionPubkey = await getBitmapExtension(
    dlmm,
    activeBinId,
    marketPriceBinId,
  );

  const [fromBinArrayPubkey] = await deriveBinArray(
    dlmm.pubkey,
    fromBinArrayIndex,
    dlmm.programAddress,
  );
  const [toBinArrayPubkey] = await deriveBinArray(
    dlmm.pubkey,
    toBinArrayIndex,
    dlmm.programAddress,
  );

  const accountsToFetch: Address[] = [
    ...(binArrayBitMapExtensionPubkey ? [binArrayBitMapExtensionPubkey] : []),
    fromBinArrayPubkey,
    ...(toBinArrayIndex !== fromBinArrayIndex ? [toBinArrayPubkey] : []),
  ];

  const fetchedAccounts = await chunkedGetMultipleAccountInfos(
    dlmm.rpc,
    accountsToFetch,
  );
  const accountExists = (address: Address) =>
    fetchedAccounts[accountsToFetch.indexOf(address)]?.exists === true;

  const preInstructions: Instruction[] = [];
  if (
    binArrayBitMapExtensionPubkey &&
    !accountExists(binArrayBitMapExtensionPubkey)
  ) {
    preInstructions.push(
      getInitializeBinArrayBitmapExtensionInstruction(
        {
          binArrayBitmapExtension: binArrayBitMapExtensionPubkey,
          funder: owner,
          lbPair: dlmm.pubkey,
        },
        { programAddress: dlmm.programAddress },
      ),
    );
  }

  const syncWithMarketPriceIx = getGoToABinInstruction(
    {
      lbPair: dlmm.pubkey,
      binArrayBitmapExtension: binArrayBitMapExtensionPubkey,
      fromBinArray: accountExists(fromBinArrayPubkey)
        ? fromBinArrayPubkey
        : undefined,
      toBinArray:
        toBinArrayIndex !== fromBinArrayIndex && accountExists(toBinArrayPubkey)
          ? toBinArrayPubkey
          : undefined,
      ...(await getEventAccounts(dlmm)),
      binId: marketPriceBinId,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [...preInstructions, syncWithMarketPriceIx] };
}
