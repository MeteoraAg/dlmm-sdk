import {
  AccountRole,
  assertAccountExists,
  containsBytes,
  fetchEncodedAccount,
  fetchEncodedAccounts,
  type Address,
  type EncodedAccount,
  type GetProgramAccountsDatasizeFilter,
  type GetProgramAccountsMemcmpFilter,
  type Instruction,
  type MaybeEncodedAccount,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from "@solana/kit";
import {
  getTransferSolInstruction,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";
import {
  fetchToken,
  findAssociatedTokenPda,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getMintDecoder,
  getMintSize,
  getMultisigSize,
  getSyncNativeInstructionDataEncoder,
  getTokenSize,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { DLMM } from "..";
import {
  LBCLMM_PROGRAM_IDS,
  MAX_BINS_PER_POSITION,
  NATIVE_MINT,
  SCALE_OFFSET,
  U64_MAX,
} from "../constants";
import {
  BIN_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR,
  BIN_ARRAY_DISCRIMINATOR,
  CLAIM_FEE_OPERATOR_DISCRIMINATOR,
  decodeBinArrayBitmapExtension,
  decodeLbPair,
  DUMMY_ZC_ACCOUNT_DISCRIMINATOR,
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
  getRebalanceLiquidityInstruction,
  LB_PAIR_DISCRIMINATOR,
  LIMIT_ORDER_DISCRIMINATOR,
  OPERATOR_DISCRIMINATOR,
  ORACLE_DISCRIMINATOR,
  POSITION_V2_DISCRIMINATOR,
  PRESET_PARAMETER2_DISCRIMINATOR,
  PRESET_PARAMETER_DISCRIMINATOR,
  TOKEN_BADGE_DISCRIMINATOR,
} from "../../generated";
import {
  AccountName,
  ActionType,
  ChunkCallback,
  DlmmRpc,
  GetOrCreateATAResponse,
  PositionPermission,
  REBALANCE_POSITION_PADDING,
  RebalanceAddLiquidityParam,
  ShrinkMode,
  StrategyParameters,
} from "../types";
import {
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "./binArray";
import {
  deriveBinArray,
  deriveEventAuthority,
  derivePlaceHolderAccountMeta,
} from "./derive";
import { Rounding, mulShr, shlDiv } from "./math";
import {
  chunkBinRange,
  getBinArrayIndexesCoverage,
  wrapPosition,
} from "./positions";
import {
  LiquidityStrategyParameters,
  buildBitFlagAndNegateStrategyParameters,
  toAmountIntoBins,
} from "./rebalance";
import { calculateTransferFeeIncludedAmount } from "./token_2022";
import Decimal from "decimal.js";

export * from "./binArray";
export * from "./derive";
export * from "./fee";
export * from "./lbPair";
export * from "./math";
export * from "./positions";
export * from "./rebalance";
export * from "./strategy";
export * from "./token_2022";
export * from "./weight";
export * from "./weightToAmounts";
export * from "./bin";
export * from "./oracle";

export function chunks<T>(array: T[], size: number): T[][] {
  return Array.apply(0, new Array(Math.ceil(array.length / size))).map(
    (_, index) => array.slice(index * size, (index + 1) * size),
  );
}

export function range<T>(min: number, max: number, mapfn: (i: number) => T) {
  const length = max - min + 1;
  return Array.from({ length }, (_, i) => mapfn(min + i));
}

export async function chunkedFetchMultiplePoolAccount(
  rpc: DlmmRpc,
  pks: Address[],
  chunkSize: number = 100,
) {
  const accounts = (
    await chunkedGetMultipleAccountInfos(rpc, pks, chunkSize)
  ).map((account) =>
    account.exists && containsBytes(account.data, LB_PAIR_DISCRIMINATOR, 0)
      ? decodeLbPair(account).data
      : null,
  );

  return accounts.filter(Boolean);
}

export async function chunkedFetchMultipleBinArrayBitmapExtensionAccount(
  rpc: DlmmRpc,
  pks: Address[],
  chunkSize: number = 100,
) {
  const accounts = (
    await chunkedGetMultipleAccountInfos(rpc, pks, chunkSize)
  ).map((account) =>
    account.exists &&
    containsBytes(account.data, BIN_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR, 0)
      ? decodeBinArrayBitmapExtension(account).data
      : null,
  );

  return accounts;
}

const ACCOUNT_TYPE_MINT = 1;

// A mint is the base layout alone or, with Token 2022 extensions, the base
// layout padded to the size of a token account, then the account type.
function isMint(account: EncodedAccount): boolean {
  const { data, programAddress } = account;
  if (
    programAddress !== TOKEN_PROGRAM_ADDRESS &&
    programAddress !== TOKEN_2022_PROGRAM_ADDRESS
  ) {
    return false;
  }
  return (
    data.length === getMintSize() ||
    (data.length > getTokenSize() &&
      data.length !== getMultisigSize() &&
      data[getTokenSize()] === ACCOUNT_TYPE_MINT)
  );
}

export async function getTokenDecimals(
  rpc: DlmmRpc,
  mint: Address,
): Promise<number> {
  const account = await fetchEncodedAccount(rpc, mint);
  assertAccountExists(account);
  if (!isMint(account)) {
    throw new Error(`Account ${mint} is not a token mint`);
  }
  const token = getMintDecoder().decode(
    account.data.subarray(0, getMintSize()),
  );
  return token.decimals;
}

export const getOrCreateATAInstruction = async (
  rpc: DlmmRpc,
  tokenMint: Address,
  owner: Address,
  programId: Address,
  payer: TransactionSigner,
): Promise<GetOrCreateATAResponse> => {
  const [toAccount] = await findAssociatedTokenPda({
    mint: tokenMint,
    owner,
    tokenProgram: programId,
  });

  const account = await fetchEncodedAccount(rpc, toAccount);

  // A wrapped SOL account can be closed by an earlier instruction of the same transaction
  if (
    tokenMint !== NATIVE_MINT &&
    account.exists &&
    account.programAddress === programId
  ) {
    return { ataPubKey: toAccount, ix: undefined };
  }

  const ix = getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata: toAccount,
    owner,
    mint: tokenMint,
    tokenProgram: programId,
  });

  return { ataPubKey: toAccount, ix };
};

export async function getTokenBalance(
  rpc: DlmmRpc,
  tokenAccount: Address,
): Promise<bigint> {
  const acc = await fetchToken(rpc, tokenAccount);
  return acc.data.amount;
}

export const wrapSOLInstruction = (
  from: TransactionSigner,
  to: Address,
  amount: bigint,
): Instruction[] => {
  return [
    getTransferSolInstruction({ source: from, destination: to, amount }),
    {
      programAddress: TOKEN_PROGRAM_ADDRESS,
      accounts: [{ address: to, role: AccountRole.WRITABLE }],
      data: getSyncNativeInstructionDataEncoder().encode({}),
    },
  ];
};

export const unwrapSOLInstruction = async (owner: TransactionSigner) => {
  const [wSolATAAccount] = await findAssociatedTokenPda({
    mint: NATIVE_MINT,
    owner: owner.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  return getCloseAccountInstruction(
    { account: wSolATAAccount, destination: owner.address, owner },
    { programAddress: TOKEN_PROGRAM_ADDRESS },
  );
};

export async function chunkedGetMultipleAccountInfos(
  rpc: DlmmRpc,
  pks: Address[],
  chunkSize: number = 100,
) {
  const accountInfos = (
    await Promise.all(
      chunks(pks, chunkSize).map((chunk) => fetchEncodedAccounts(rpc, chunk)),
    )
  ).flat();

  // An account the System Program owns is not initialized
  return accountInfos.map((account): MaybeEncodedAccount =>
    account.exists && account.programAddress === SYSTEM_PROGRAM_ADDRESS
      ? { address: account.address, exists: false }
      : account,
  );
}

export async function fetchBinArrayExistence(
  rpc: DlmmRpc,
  lbPair: Address,
  programAddress: Address,
  binArrayIndexes: bigint[],
): Promise<{ index: bigint; address: Address; exists: boolean }[]> {
  const addresses = await Promise.all(
    binArrayIndexes.map(
      async (index) => (await deriveBinArray(lbPair, index, programAddress))[0],
    ),
  );
  const accounts = await chunkedGetMultipleAccountInfos(rpc, addresses);

  return binArrayIndexes.map((index, i) => ({
    index,
    address: addresses[i],
    exists: accounts[i].exists && accounts[i].programAddress === programAddress,
  }));
}

/**
 * Fetches program accounts in a chunked manner to handle large result sets.
 *
 * This function uses a two-phase approach to avoid RPC timeouts and response size limits:
 * 1. First fetches only account pubkeys using dataSlice with zero length
 * 2. Then fetches full account data in chunks using getMultipleAccounts
 *
 * This is particularly useful when fetching many accounts (e.g., 1000+ positions)
 * where a single getProgramAccounts call might timeout or exceed the 50MB response limit.
 *
 * @param rpc - The Solana RPC object
 * @param programAddress - The program address to fetch accounts from
 * @param filters - Array of filters to apply (e.g., account discriminator, owner filter)
 * @param chunkSize - Optional number of accounts to fetch per chunk (default: 100)
 * @param onChunkFetched - Optional callback called as each chunk completes (in parallel mode, order not guaranteed)
 * @param isParallelExecution - Optional flag to control execution mode. When true, chunks are fetched in parallel. When false (default), chunks are fetched sequentially.
 * @returns Array of objects containing pubkey and account info
 */
export async function chunkedGetProgramAccounts(
  rpc: DlmmRpc,
  programAddress: Address,
  filters: (
    GetProgramAccountsMemcmpFilter | GetProgramAccountsDatasizeFilter
  )[],
  chunkSize: number = 100,
  onChunkFetched?: ChunkCallback,
  isParallelExecution: boolean = false,
): Promise<{ pubkey: Address; account: EncodedAccount }[]> {
  // Fetch only pubkeys using dataSlice with zero length
  const accountsWithoutData = await rpc
    .getProgramAccounts(programAddress, {
      encoding: "base64",
      filters,
      dataSlice: { offset: 0, length: 0 },
    })
    .send();

  if (accountsWithoutData.length === 0) {
    return [];
  }

  const pubkeys = accountsWithoutData.map((account) => account.pubkey);
  const totalAccounts = pubkeys.length;

  // Fetch full account data in chunks
  const chunkedPks = chunks(pubkeys, chunkSize);
  const totalChunks = chunkedPks.length;

  // Track progress for callback
  let chunksLoaded = 0;
  let accountsLoaded = 0;

  // Results array to maintain order
  const chunkResults: MaybeEncodedAccount[][] = new Array(totalChunks);

  const processChunk = async (chunk: Address[], chunkIndex: number) => {
    const chunkAccountInfos = await fetchEncodedAccounts(rpc, chunk);
    chunkResults[chunkIndex] = chunkAccountInfos;

    // Call callback if provided
    if (onChunkFetched) {
      const chunkAccounts: {
        pubkey: Address;
        account: EncodedAccount;
      }[] = [];
      const startIdx = chunkIndex * chunkSize;
      for (let i = 0; i < chunkAccountInfos.length; i++) {
        const accountInfo = chunkAccountInfos[i];
        if (accountInfo.exists) {
          chunkAccounts.push({
            pubkey: pubkeys[startIdx + i],
            account: accountInfo,
          });
        }
      }

      chunksLoaded++;
      accountsLoaded += chunkAccounts.length;

      onChunkFetched(chunkAccounts, {
        chunksLoaded,
        totalChunks,
        accountsLoaded,
        totalAccounts,
      });
    }
  };

  if (isParallelExecution) {
    // Parallel execution (callback progress is approximate due to parallel execution)
    await Promise.all(
      chunkedPks.map((chunk, chunkIndex) => processChunk(chunk, chunkIndex)),
    );
  } else {
    // Sequential execution (callback progress is accurate and in order)
    for (let chunkIndex = 0; chunkIndex < chunkedPks.length; chunkIndex++) {
      await processChunk(chunkedPks[chunkIndex], chunkIndex);
    }
  }

  // Combine all results in order
  const result: { pubkey: Address; account: EncodedAccount }[] = [];
  for (let chunkIndex = 0; chunkIndex < chunkResults.length; chunkIndex++) {
    const chunkAccountInfos = chunkResults[chunkIndex];
    const startIdx = chunkIndex * chunkSize;
    for (let i = 0; i < chunkAccountInfos.length; i++) {
      const accountInfo = chunkAccountInfos[i];
      if (accountInfo.exists) {
        result.push({
          pubkey: pubkeys[startIdx + i],
          account: accountInfo,
        });
      }
    }
  }

  return result;
}

export type Cluster = "devnet" | "mainnet-beta";

export type Opt = {
  cluster?: Cluster | "localhost";
  programAddress?: Address;
  skipSolWrappingOperation?: boolean;
};

export function getProgramAddress(opt?: Opt) {
  const cluster = opt?.cluster || "mainnet-beta";

  return opt?.programAddress ?? LBCLMM_PROGRAM_IDS[cluster];
}

const ACCOUNT_DISCRIMINATORS: Record<AccountName, ReadonlyUint8Array> = {
  binArray: BIN_ARRAY_DISCRIMINATOR,
  binArrayBitmapExtension: BIN_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR,
  claimFeeOperator: CLAIM_FEE_OPERATOR_DISCRIMINATOR,
  dummyZcAccount: DUMMY_ZC_ACCOUNT_DISCRIMINATOR,
  lbPair: LB_PAIR_DISCRIMINATOR,
  limitOrder: LIMIT_ORDER_DISCRIMINATOR,
  operator: OPERATOR_DISCRIMINATOR,
  oracle: ORACLE_DISCRIMINATOR,
  positionV2: POSITION_V2_DISCRIMINATOR,
  presetParameter: PRESET_PARAMETER_DISCRIMINATOR,
  presetParameter2: PRESET_PARAMETER2_DISCRIMINATOR,
  tokenBadge: TOKEN_BADGE_DISCRIMINATOR,
};

export function getAccountDiscriminator(
  accountName: AccountName,
): ReadonlyUint8Array {
  return ACCOUNT_DISCRIMINATORS[accountName];
}

/**
 * Caps a slippage percentage to be between 0 and 100.
 * @param slippage The slippage percentage to be capped.
 * @returns The capped slippage percentage.
 */
export function capSlippagePercentage(slippage: number) {
  if (slippage > 100) {
    slippage = 100;
  }

  if (slippage < 0) {
    slippage = 0;
  }

  return slippage;
}
/**
 * Given a slippage percentage and a bin step, calculate the maximum number of bins
 * that the user is willing to allow the active bin to drift from the target price.
 * If the slippage percentage is 0 or null, return the maxActiveBinSlippage instead.
 *
 * @param slippagePercentage The slippage percentage in basis points.
 * @param binStep The bin step of the pair.
 * @param maxActiveBinSlippage The maximum number of bins that the active bin can drift.
 * @returns The maximum number of bins that the user is willing to allow the active bin to drift.
 */
export function getAndCapMaxActiveBinSlippage(
  slippagePercentage: number,
  binStep: number,
  maxActiveBinSlippage: number,
) {
  return slippagePercentage
    ? Math.ceil(slippagePercentage / (binStep / 100))
    : maxActiveBinSlippage;
}

/**
 * Calculates the number of bins in a given range.
 *
 * @param minBinId The minimum bin id of the range.
 * @param maxBinId The maximum bin id of the range.
 * @returns The number of bins in the range.
 */
export function getBinCount(minBinId: number, maxBinId: number) {
  return maxBinId - minBinId + 1;
}

/**
 * Calculates the maximum amount of tokens after applying slippage to the given amount.
 *
 * @param amount The amount of tokens before slippage.
 * @param slippage The percentage of slippage to apply.
 * @returns The maximum amount of tokens after applying slippage. If the slippage is 100%, the maximum amount is U64_MAX.
 *
 **/
export function getSlippageMaxAmount(amount: bigint, slippage: number) {
  if (slippage == 100) {
    return U64_MAX;
  }

  const amountDecimal = new Decimal(amount.toString());

  const slippageAppliedAmount = BigInt(
    amountDecimal
      .mul(new Decimal(100 + slippage))
      .div(new Decimal(100))
      .floor()
      .toFixed(),
  );

  return slippageAppliedAmount;
}

/**
 * Calculates the minimum amount of tokens after applying slippage to the given amount.
 *
 * @param amount The amount of tokens before slippage.
 * @param slippage The percentage of slippage to apply.
 * @returns The minimum amount of tokens after applying slippage.
 */
export function getSlippageMinAmount(amount: bigint, slippage: number) {
  const amountDecimal = new Decimal(amount.toString());
  return BigInt(
    amountDecimal
      .mul(new Decimal(100 - slippage))
      .div(new Decimal(100))
      .ceil()
      .toFixed(),
  );
}

/**
 * Calculates the number of positions required to cover a range of bins.
 *
 * @param binCount The number of bins in the range.
 * @returns The number of positions required to cover the range of bins.
 */
export function getPositionCountByBinCount(binCount: number) {
  return Math.ceil(binCount / Number(MAX_BINS_PER_POSITION));
}

/**
 * Adjusts the liquidity parameters to reset uninvolved liquidity based on delta IDs.
 *
 * This function modifies the provided liquidity strategy parameters by resetting
 * the x0, y0, deltaX, and deltaY values when certain conditions regarding the
 * minDeltaId and maxDeltaId are met. If the maxDeltaId is less than or equal
 * to the end of the bid side delta ID, x0 and deltaX are set to zero. If the
 * minDeltaId is greater than or equal to the start of the ask side delta ID,
 * y0 and deltaY are set to zero.
 *
 * @param minDeltaId - The minimum delta ID.
 * @param maxDeltaId - The maximum delta ID.
 * @param favorXInActiveId - A boolean indicating if X is favored in the active bin.
 * @param params - The liquidity strategy parameters containing x0, y0, deltaX, and deltaY.
 * @returns An object containing the adjusted x0, y0, deltaX, and deltaY values.
 */

export function resetUninvolvedLiquidityParams(
  minDeltaId: number,
  maxDeltaId: number,
  favorXInActiveId: boolean,
  params: LiquidityStrategyParameters,
) {
  const endBidSideDeltaId = favorXInActiveId ? -1 : 0;
  const startAskSideDeltaId = endBidSideDeltaId + 1;

  let x0 = params.x0;
  let y0 = params.y0;
  let deltaX = params.deltaX;
  let deltaY = params.deltaY;

  if (maxDeltaId <= endBidSideDeltaId) {
    deltaX = 0n;
    x0 = 0n;
  }

  if (minDeltaId >= startAskSideDeltaId) {
    deltaY = 0n;
    y0 = 0n;
  }

  return {
    x0,
    y0,
    deltaX,
    deltaY,
  };
}

export async function chunkDepositWithRebalanceEndpoint(
  dlmm: DLMM,
  strategy: StrategyParameters,
  slippagePercentage: number,
  maxActiveBinSlippage: number,
  position: Address,
  positionMinBinId: number,
  positionMaxBinId: number,
  liquidityStrategyParameters: LiquidityStrategyParameters,
  owner: TransactionSigner,
  payer: TransactionSigner,
  // When isParallel = false, instructions must be executed sequentially
  isParallel: boolean,
  skipSolWrappingOperation: boolean = false,
) {
  const { slices, accounts: transferHookAccounts } =
    dlmm.getPotentialToken2022IxDataAndAccounts(ActionType.Liquidity);

  const [[userTokenX], [userTokenY]] = await Promise.all([
    findAssociatedTokenPda({
      mint: dlmm.lbPair.tokenXMint,
      owner: owner.address,
      tokenProgram: dlmm.tokenX.owner,
    }),
    findAssociatedTokenPda({
      mint: dlmm.lbPair.tokenYMint,
      owner: owner.address,
      tokenProgram: dlmm.tokenY.owner,
    }),
  ]);

  const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata: userTokenX,
    owner: owner.address,
    mint: dlmm.lbPair.tokenXMint,
    tokenProgram: dlmm.tokenX.owner,
  });

  const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata: userTokenY,
    owner: owner.address,
    mint: dlmm.lbPair.tokenYMint,
    tokenProgram: dlmm.tokenY.owner,
  });

  const bitmapPubkey = (
    await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress)
  )[0];

  const eventAuthority = (await deriveEventAuthority(dlmm.programAddress))[0];

  const chunkedAddLiquidityIx: Instruction[][] = [];
  const chunkedBinRange = chunkBinRange(positionMinBinId, positionMaxBinId);

  const binArrayOrBitmapInitTracking = new Set<String>();

  let readBinRanges = chunkedBinRange;
  const [positionAccount] = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
    position,
  ]);
  if (positionAccount.exists) {
    // A position that keeps its bins grows over the gap to the deposit, and the program reads the bin arrays in between
    const currentPosition = wrapPosition(position, positionAccount);
    const keepsBins = [
      ...currentPosition.liquidityShares(),
      ...currentPosition
        .feeInfos()
        .flatMap(({ feeXPending, feeYPending }) => [feeXPending, feeYPending]),
      ...currentPosition
        .rewardInfos()
        .flatMap(({ rewardPendings }) => rewardPendings),
    ].some((amount) => amount > 0n);
    const lastChunk = chunkedBinRange.length - 1;
    // Any parallel chunk can land first. Only the first one can shrink the lower side and only the last of several the upper side
    readBinRanges = chunkedBinRange.map(({ lowerBinId, upperBinId }, i) => ({
      lowerBinId:
        keepsBins || (isParallel && i > 0)
          ? Math.min(lowerBinId, currentPosition.upperBinId() + 1)
          : lowerBinId,
      upperBinId:
        keepsBins || (isParallel && (i === 0 || i < lastChunk))
          ? Math.max(upperBinId, currentPosition.lowerBinId() - 1)
          : upperBinId,
    }));
  }

  const windowBinArrays = new Map(
    (
      await fetchBinArrayExistence(
        dlmm.rpc,
        dlmm.pubkey,
        dlmm.programAddress,
        getBinArrayIndexesCoverage(
          Math.min(...readBinRanges.map((range) => range.lowerBinId)) -
            maxActiveBinSlippage,
          Math.max(...readBinRanges.map((range) => range.upperBinId)) +
            maxActiveBinSlippage,
        ),
      )
    ).map((binArray) => [binArray.index, binArray]),
  );

  for (let i = 0; i < chunkedBinRange.length; i++) {
    const chunkMinBinId = chunkedBinRange[i].lowerBinId;
    const chunkMaxBinId = chunkedBinRange[i].upperBinId;

    const { lowerBinId: lowestReadBinId, upperBinId: highestReadBinId } =
      readBinRanges[i];

    const initBinArrayIxs: Instruction[] = [];
    const initBitmapIxs: Instruction[] = [];

    const binArrayIndexes = getBinArrayIndexesCoverage(
      lowestReadBinId,
      highestReadBinId,
    );

    const overflowDefaultBinArrayBitmap = binArrayIndexes.reduce(
      (acc, binArrayIndex) =>
        acc || isOverflowDefaultBinArrayBitmap(binArrayIndex),
      false,
    );

    if (overflowDefaultBinArrayBitmap) {
      const initBitmapIx = getInitializeBinArrayBitmapExtensionInstruction(
        {
          binArrayBitmapExtension: bitmapPubkey,
          lbPair: dlmm.pubkey,
          funder: payer,
        },
        { programAddress: dlmm.programAddress },
      );

      initBitmapIxs.push(initBitmapIx);
      binArrayOrBitmapInitTracking.add(bitmapPubkey);
    }

    const requiredBinArrayIndexes = new Set(binArrayIndexes);
    const passedBinArrays = getBinArrayIndexesCoverage(
      lowestReadBinId - maxActiveBinSlippage,
      highestReadBinId + maxActiveBinSlippage,
    )
      .map((index) => windowBinArrays.get(index)!)
      .filter(
        ({ index, exists }) => exists || requiredBinArrayIndexes.has(index),
      );

    for (const { index, address, exists } of passedBinArrays) {
      if (exists) continue;

      const initBinArrayIx = getInitializeBinArrayInstruction(
        {
          binArray: address,
          funder: payer,
          lbPair: dlmm.pubkey,
          index,
        },
        { programAddress: dlmm.programAddress },
      );

      if (isParallel) {
        initBinArrayIxs.push(initBinArrayIx);
      } else if (!binArrayOrBitmapInitTracking.has(address)) {
        binArrayOrBitmapInitTracking.add(address);
        initBinArrayIxs.push(initBinArrayIx);
      }
    }

    const passBitmap =
      overflowDefaultBinArrayBitmap ||
      passedBinArrays.some(({ index }) =>
        isOverflowDefaultBinArrayBitmap(index),
      );

    const minDeltaId = chunkMinBinId - dlmm.lbPair.activeId;
    const maxDeltaId = chunkMaxBinId - dlmm.lbPair.activeId;

    const { deltaX, deltaY, x0, y0 } = resetUninvolvedLiquidityParams(
      minDeltaId,
      maxDeltaId,
      strategy.singleSidedX,
      {
        ...liquidityStrategyParameters,
      },
    );

    const { bitFlag, ...baseAndDelta } =
      buildBitFlagAndNegateStrategyParameters(x0, y0, deltaX, deltaY);

    const addParam: RebalanceAddLiquidityParam = {
      minDeltaId,
      maxDeltaId,
      x0: baseAndDelta.x0,
      y0: baseAndDelta.y0,
      deltaX: baseAndDelta.deltaX,
      deltaY: baseAndDelta.deltaY,
      bitFlag,
      favorXInActiveId: strategy.singleSidedX,
      padding: new Uint8Array(36),
    };

    const { totalXAmount, totalYAmount } = toAmountIntoBins(
      dlmm.lbPair.activeId,
      minDeltaId,
      maxDeltaId,
      deltaX,
      deltaY,
      x0,
      y0,
      dlmm.lbPair.binStep,
      strategy.singleSidedX,
    ).reduce(
      (acc, bin) => {
        return {
          totalXAmount: acc.totalXAmount + bin.amountX,
          totalYAmount: acc.totalYAmount + bin.amountY,
        };
      },
      {
        totalXAmount: 0n,
        totalYAmount: 0n,
      },
    );

    const totalXAmountIncludeTransferFee = calculateTransferFeeIncludedAmount(
      totalXAmount,
      dlmm.tokenX.mint,
      dlmm.clock.epoch,
    ).amount;

    const totalYAmountIncludeTransferFee = calculateTransferFeeIncludedAmount(
      totalYAmount,
      dlmm.tokenY.mint,
      dlmm.clock.epoch,
    ).amount;

    const maxTotalXAmount = calculateTransferFeeIncludedAmount(
      toAmountIntoBins(
        dlmm.lbPair.activeId - maxActiveBinSlippage,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        dlmm.lbPair.binStep,
        strategy.singleSidedX,
      ).reduce((sum, bin) => sum + bin.amountX, 0n),
      dlmm.tokenX.mint,
      dlmm.clock.epoch,
    ).amount;

    const maxDepositXAmount = getSlippageMaxAmount(
      totalXAmountIncludeTransferFee,
      slippagePercentage,
    );

    const maxDepositYAmount = getSlippageMaxAmount(
      totalYAmountIncludeTransferFee,
      slippagePercentage,
    );

    let shrinkMode: ShrinkMode;

    if (isParallel) {
      if (i == 0) {
        shrinkMode = ShrinkMode.NoShrinkRight;
      } else if (i == chunkedBinRange.length - 1) {
        shrinkMode = ShrinkMode.NoShrinkLeft;
      } else {
        shrinkMode = ShrinkMode.NoShrinkBoth;
      }
    } else {
      shrinkMode = ShrinkMode.ShrinkBoth;
    }

    const rebalanceIx = getRebalanceLiquidityInstruction(
      {
        binArrayBitmapExtension: passBitmap ? bitmapPubkey : null,
        lbPair: dlmm.pubkey,
        position,
        owner,
        tokenXMint: dlmm.lbPair.tokenXMint,
        tokenYMint: dlmm.lbPair.tokenYMint,
        userTokenX,
        userTokenY,
        reserveX: dlmm.lbPair.reserveX,
        reserveY: dlmm.lbPair.reserveY,
        tokenXProgram: dlmm.tokenX.owner,
        tokenYProgram: dlmm.tokenY.owner,
        rentPayer: payer,
        eventAuthority,
        program: dlmm.programAddress,
        params: {
          activeId: dlmm.lbPair.activeId,
          maxActiveBinSlippage,
          shouldClaimFee: false,
          shouldClaimReward: false,
          minWithdrawXAmount: 0n,
          minWithdrawYAmount: 0n,
          maxDepositXAmount,
          maxDepositYAmount,
          removes: [],
          adds: [addParam],
          shrinkMode,
          padding: REBALANCE_POSITION_PADDING,
        },
        remainingAccountsInfo: {
          slices,
        },
      },
      { programAddress: dlmm.programAddress },
    );

    const rebalanceIxWithRemainingAccounts = {
      ...rebalanceIx,
      accounts: [
        ...rebalanceIx.accounts,
        ...transferHookAccounts,
        ...passedBinArrays.map(({ address }) => ({
          address,
          role: AccountRole.WRITABLE,
        })),
        derivePlaceHolderAccountMeta(dlmm.programAddress),
      ],
    };

    const addLiquidityIxs: Instruction[] = [];

    addLiquidityIxs.push(...initBitmapIxs, ...initBinArrayIxs);

    if (isParallel) {
      addLiquidityIxs.push(createUserTokenXIx);
      addLiquidityIxs.push(createUserTokenYIx);
    }

    if (dlmm.tokenX.publicKey === NATIVE_MINT && !skipSolWrappingOperation) {
      const wrapSOLIx = wrapSOLInstruction(
        owner,
        userTokenX,
        maxDepositXAmount === U64_MAX ? maxTotalXAmount : maxDepositXAmount,
      );

      if (!isParallel) {
        addLiquidityIxs.push(createUserTokenXIx);
      }
      addLiquidityIxs.push(...wrapSOLIx);
    }

    if (dlmm.tokenY.publicKey === NATIVE_MINT && !skipSolWrappingOperation) {
      const wrapSOLIx = wrapSOLInstruction(
        owner,
        userTokenY,
        maxDepositYAmount === U64_MAX ? totalYAmount : maxDepositYAmount,
      );

      if (!isParallel) {
        addLiquidityIxs.push(createUserTokenYIx);
      }
      addLiquidityIxs.push(...wrapSOLIx);
    }

    addLiquidityIxs.push(rebalanceIxWithRemainingAccounts);

    if (dlmm.tokenX.publicKey === NATIVE_MINT && !skipSolWrappingOperation) {
      addLiquidityIxs.push(
        getCloseAccountInstruction(
          { account: userTokenX, destination: owner.address, owner },
          { programAddress: TOKEN_PROGRAM_ADDRESS },
        ),
      );
    }

    if (dlmm.tokenY.publicKey === NATIVE_MINT && !skipSolWrappingOperation) {
      addLiquidityIxs.push(
        getCloseAccountInstruction(
          { account: userTokenY, destination: owner.address, owner },
          { programAddress: TOKEN_PROGRAM_ADDRESS },
        ),
      );
    }

    chunkedAddLiquidityIx.push(addLiquidityIxs);
  }

  return chunkedAddLiquidityIx;
}

export function encodePositionPermissions(
  permissions: PositionPermission[],
): number {
  return permissions.reduce((acc, perm) => {
    return acc | (1 << perm);
  }, 0);
}
