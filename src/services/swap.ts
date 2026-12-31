import {
  AccountMeta,
  AccountRole,
  Address,
  address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import { NATIVE_MINT } from "../constants";
import { type DLMM } from "../dlmm";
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
  deriveBinArrayBitmapExtension,
  findNextBinArrayIndexWithLiquidity,
  getBinArrayLowerUpperBinId,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { deriveBinArray, deriveEventAuthority } from "../helpers/derive";
import { isSupportLimitOrder } from "../helpers/lbPair";
import {
  getOrCreateATAInstruction,
  unwrapSOLInstruction,
  wrapSOLInstruction,
} from "../helpers/token";
import { getPricePerLamport } from "../math/price";
import {
  BinArray,
  MEMO_PROGRAM_ID,
  SwapExactOutParams,
  SwapParams,
  SwapWithPriceImpactParams,
} from "../types";

export async function swapExactOut(
  dlmm: DLMM,
  {
    inToken,
    outToken,
    outAmount,
    maxInAmount,
    lbPair,
    user,
    binArraysPubkey,
  }: SwapExactOutParams,
): Promise<{ instructions: Instruction[] }> {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];
  const postInstructions: Array<Instruction> = [];

  const [inTokenProgram, outTokenProgram] =
    inToken === dlmm.lbPair.tokenXMint
      ? [dlmm.tokenX.owner, dlmm.tokenY.owner]
      : [dlmm.tokenY.owner, dlmm.tokenX.owner];

  const [
    { ataPubKey: userTokenIn, ix: createInTokenAccountIx },
    { ataPubKey: userTokenOut, ix: createOutTokenAccountIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      inToken,
      user.address,
      inTokenProgram,
      user,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      outToken,
      user.address,
      outTokenProgram,
      user,
    ),
  ]);
  createInTokenAccountIx && preInstructions.push(createInTokenAccountIx);
  createOutTokenAccountIx && preInstructions.push(createOutTokenAccountIx);

  if (inToken === NATIVE_MINT && !dlmm.opt?.skipSolWrappingOperation) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenIn, maxInAmount);

    preInstructions.push(...wrapSOLIx);

    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  if (outToken === NATIVE_MINT && !dlmm.opt?.skipSolWrappingOperation) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(
      user.address,
      inToken === dlmm.tokenX.publicKey ? "toPool" : "fromPool",
      inToken === dlmm.tokenX.publicKey ? "fromPool" : "toPool",
    );

  const binArrays: AccountMeta[] = binArraysPubkey.map((pubkey) => {
    return {
      address: pubkey,
      role: AccountRole.WRITABLE,
    };
  });

  const swapIx = getSwapExactOut2Instruction(
    {
      lbPair,
      reserveX: dlmm.lbPair.reserveX,
      reserveY: dlmm.lbPair.reserveY,
      tokenXMint: dlmm.lbPair.tokenXMint,
      tokenYMint: dlmm.lbPair.tokenYMint,
      tokenXProgram: dlmm.tokenX.owner,
      tokenYProgram: dlmm.tokenY.owner,
      user,
      userTokenIn,
      userTokenOut,
      binArrayBitmapExtension: dlmm.binArrayBitmapExtension
        ? dlmm.binArrayBitmapExtension.publicKey
        : null,
      oracle: dlmm.lbPair.oracle,
      hostFeeIn: null,
      memoProgram: MEMO_PROGRAM_ID,
      eventAuthority,
      program: dlmm.programAddress,
      maxInAmount,
      outAmount,
      remainingAccountsInfo: { slices },
    },
    { programAddress: dlmm.programAddress },
  );

  const instructions = [
    ...preInstructions,
    {
      ...swapIx,
      accounts: [...swapIx.accounts, ...transferHookAccounts, ...binArrays],
    },
    ...postInstructions,
  ];

  return { instructions };
}

export async function swapWithPriceImpact(
  dlmm: DLMM,
  {
    inToken,
    outToken,
    inAmount,
    lbPair,
    user,
    priceImpact,
    binArraysPubkey,
  }: SwapWithPriceImpactParams,
): Promise<{
  instructions: Instruction[];
}> {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];
  const postInstructions: Array<Instruction> = [];

  const [inTokenProgram, outTokenProgram] =
    inToken === dlmm.lbPair.tokenXMint
      ? [dlmm.tokenX.owner, dlmm.tokenY.owner]
      : [dlmm.tokenY.owner, dlmm.tokenX.owner];

  const [
    { ataPubKey: userTokenIn, ix: createInTokenAccountIx },
    { ataPubKey: userTokenOut, ix: createOutTokenAccountIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      inToken,
      user.address,
      inTokenProgram,
      user,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      outToken,
      user.address,
      outTokenProgram,
      user,
    ),
  ]);
  createInTokenAccountIx && preInstructions.push(createInTokenAccountIx);
  createOutTokenAccountIx && preInstructions.push(createOutTokenAccountIx);

  if (inToken === NATIVE_MINT && !dlmm.opt?.skipSolWrappingOperation) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenIn, inAmount);

    preInstructions.push(...wrapSOLIx);

    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  if (outToken === NATIVE_MINT && !dlmm.opt?.skipSolWrappingOperation) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  // TODO: needs some refinement in case binArray not yet initialized
  const binArrays: AccountMeta[] = binArraysPubkey.map((pubkey) => {
    return {
      address: pubkey,
      role: AccountRole.WRITABLE,
    };
  });

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(
      user.address,
      inToken === dlmm.tokenX.publicKey ? "toPool" : "fromPool",
      inToken === dlmm.tokenX.publicKey ? "fromPool" : "toPool",
    );

  const swapIx = getSwapWithPriceImpact2Instruction(
    {
      lbPair,
      reserveX: dlmm.lbPair.reserveX,
      reserveY: dlmm.lbPair.reserveY,
      tokenXMint: dlmm.lbPair.tokenXMint,
      tokenYMint: dlmm.lbPair.tokenYMint,
      tokenXProgram: dlmm.tokenX.owner,
      tokenYProgram: dlmm.tokenY.owner,
      user,
      userTokenIn,
      userTokenOut,
      binArrayBitmapExtension: dlmm.binArrayBitmapExtension
        ? dlmm.binArrayBitmapExtension.publicKey
        : null,
      oracle: dlmm.lbPair.oracle,
      hostFeeIn: null,
      memoProgram: MEMO_PROGRAM_ID,
      eventAuthority,
      program: dlmm.programAddress,
      amountIn: inAmount,
      activeId: dlmm.lbPair.activeId,
      maxPriceImpactBps: priceImpact,
      remainingAccountsInfo: { slices },
    },
    { programAddress: dlmm.programAddress },
  );

  const instructions = [
    ...preInstructions,
    {
      ...swapIx,
      accounts: [...swapIx.accounts, ...transferHookAccounts, ...binArrays],
    },
    ...postInstructions,
  ];

  return { instructions };
}

export async function swap(
  dlmm: DLMM,
  {
    inToken,
    outToken,
    inAmount,
    minOutAmount,
    lbPair,
    user,
    binArraysPubkey,
  }: SwapParams,
): Promise<{ instructions: Instruction[] }> {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];
  const postInstructions: Array<Instruction> = [];

  const [inTokenProgram, outTokenProgram] =
    inToken === dlmm.lbPair.tokenXMint
      ? [dlmm.tokenX.owner, dlmm.tokenY.owner]
      : [dlmm.tokenY.owner, dlmm.tokenX.owner];

  const [
    { ataPubKey: userTokenIn, ix: createInTokenAccountIx },
    { ataPubKey: userTokenOut, ix: createOutTokenAccountIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      inToken,
      user.address,
      inTokenProgram,
      user,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      outToken,
      user.address,
      outTokenProgram,
      user,
    ),
  ]);
  createInTokenAccountIx && preInstructions.push(createInTokenAccountIx);
  createOutTokenAccountIx && preInstructions.push(createOutTokenAccountIx);

  if (inToken === NATIVE_MINT && !dlmm.opt?.skipSolWrappingOperation) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenIn, inAmount);

    preInstructions.push(...wrapSOLIx);

    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  if (outToken === NATIVE_MINT && !dlmm.opt?.skipSolWrappingOperation) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  // TODO: needs some refinement in case binArray not yet initialized
  const binArrays: AccountMeta[] = binArraysPubkey.map((pubkey) => {
    return {
      address: pubkey,
      role: AccountRole.WRITABLE,
    };
  });

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(
      user.address,
      inToken === dlmm.tokenX.publicKey ? "toPool" : "fromPool",
      inToken === dlmm.tokenX.publicKey ? "fromPool" : "toPool",
    );

  const swapIx = getSwap2Instruction(
    {
      lbPair,
      reserveX: dlmm.lbPair.reserveX,
      reserveY: dlmm.lbPair.reserveY,
      tokenXMint: dlmm.lbPair.tokenXMint,
      tokenYMint: dlmm.lbPair.tokenYMint,
      tokenXProgram: dlmm.tokenX.owner,
      tokenYProgram: dlmm.tokenY.owner,
      user,
      userTokenIn,
      userTokenOut,
      binArrayBitmapExtension: dlmm.binArrayBitmapExtension
        ? dlmm.binArrayBitmapExtension.publicKey
        : null,
      oracle: dlmm.lbPair.oracle,
      hostFeeIn: null,
      memoProgram: MEMO_PROGRAM_ID,
      eventAuthority,
      program: dlmm.programAddress,
      amountIn: inAmount,
      minAmountOut: minOutAmount,
      remainingAccountsInfo: { slices },
    },
    { programAddress: dlmm.programAddress },
  );

  const instructions = [
    ...preInstructions,
    {
      ...swapIx,
      accounts: [...swapIx.accounts, ...transferHookAccounts, ...binArrays],
    },
    ...postInstructions,
  ];

  return { instructions };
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

  const binArrayBitMapExtensionPubkey =
    isOverflowDefaultBinArrayBitmap(fromBinArrayIndex) ||
    isOverflowDefaultBinArrayBitmap(toBinArrayIndex)
      ? (
          await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress)
        )[0]
      : null;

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

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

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
        : null,
      toBinArray:
        toBinArrayIndex !== fromBinArrayIndex && accountExists(toBinArrayPubkey)
          ? toBinArrayPubkey
          : null,
      eventAuthority,
      program: dlmm.programAddress,
      binId: marketPriceBinId,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [...preInstructions, syncWithMarketPriceIx] };
}
