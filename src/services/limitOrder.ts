import {
  decodeMint,
  decodeToken,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  type Mint,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  type Account,
  Address,
  type EncodedAccount,
  fetchEncodedAccount,
  Instruction,
  isOption,
  TransactionSigner,
  unwrapOption,
} from "@solana/kit";
import {
  LAMPORTS_PER_SOL,
  MAX_BIN_PER_LIMIT_ORDER,
  NATIVE_MINT,
} from "../constants";
import type { DLMM } from "../dlmm";
import {
  decodeBinArray,
  decodeLbPair,
  getBinArrayBitmapExtensionSize,
  getBinArraySize,
  getCancelLimitOrderInstruction,
  getCloseLimitOrderIfEmptyInstruction,
  getPlaceLimitOrderInstruction,
  type PlaceLimitOrderParamsArgs,
} from "../generated";
import {
  limitOrderFilter,
  limitOrderLbPairFilter,
  limitOrderOwnerFilter,
} from "../helpers/accountFilters";
import {
  chunkedGetMultipleAccountInfos,
  chunkedGetProgramAccounts,
  fetchBinArrayExistence,
} from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  getBinArrayInfoForNonContiguousBinIds,
  getBinArrayLowerUpperBinId,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { getTokenProgramId } from "../helpers/lbPair";
import { ILimitOrder, wrapLimitOrder } from "../helpers/limitOrder";
import { unwrapSOLInstruction, wrapSOLInstruction } from "../helpers/token";
import { getMultipleMintsExtraAccountMetasForTransferHook } from "../helpers/token2022";
import { getProgramAddress, Opt } from "../helpers/utils";
import { SYSVAR_CLOCK_ADDRESS } from "../sysvars";
import {
  BinArray,
  Clock,
  ClockLayout,
  DlmmRpc,
  LIMIT_ORDER_BIN_DATA_SIZE,
  LIMIT_ORDER_MIN_SIZE,
  LimitOrderInfo,
  MEMO_PROGRAM_ID,
  ParsedLimitOrderWithPubkey,
  RemainingAccountsInfoSlice,
  TokenReserve,
} from "../types";
import {
  existingAccount,
  getEventAccounts,
  getRentExemptions,
  getTokenAccounts,
  initializeBinArrayInstruction,
  initializeBitmapExtensionInstruction,
  toWritable,
  withRemainingAccounts,
} from "./common";
import { resolveTokenTransferHook } from "./transferHook";

export interface QuoteCreateLimitOrderParams {
  bins: { id: number }[];
  relativeBin?: { activeId: number };
}

export interface PlaceLimitOrderParams {
  owner: Address;
  payer: TransactionSigner;
  sender: TransactionSigner;
  limitOrder: TransactionSigner;
  params: Omit<PlaceLimitOrderParamsArgs, "padding">;
}

export interface CancelLimitOrderParams {
  limitOrderPubkey: Address;
  owner: TransactionSigner;
  rentReceiver: Address;
  binIds: number[];
}

export interface CloseLimitOrderIfEmptyParams {
  limitOrder: Address;
  owner: TransactionSigner;
  rentReceiver: Address;
}

export async function getLimitOrdersByUserAndTokenAddress(
  rpc: DlmmRpc,
  userPubKey: Address,
  tokenMint: Address,
  opt?: Opt,
): Promise<Map<string, LimitOrderInfo>> {
  const programAddress = getProgramAddress(opt);

  const limitOrderAccounts = await chunkedGetProgramAccounts(
    rpc,
    programAddress,
    [limitOrderFilter(), limitOrderOwnerFilter(userPubKey)],
  );

  const limitOrders = limitOrderAccounts.map(({ pubkey, account }) =>
    wrapLimitOrder(pubkey, account),
  );

  if (limitOrders.length === 0) {
    return new Map();
  }

  const lbPairKeys = [...new Set(limitOrders.map((lo) => lo.lbPair()))];
  const lbPairAccounts = await chunkedGetMultipleAccountInfos(rpc, lbPairKeys);

  const matchingLbPairs = lbPairKeys
    .map((publicKey, i) => {
      const account = lbPairAccounts[i];
      if (!account.exists) {
        throw new Error(`LB Pair account ${publicKey} not found`);
      }
      return { publicKey, lbPair: decodeLbPair(account).data };
    })
    .filter(
      ({ lbPair }) =>
        lbPair.tokenXMint === tokenMint || lbPair.tokenYMint === tokenMint,
    );

  if (matchingLbPairs.length === 0) {
    return new Map();
  }

  const matchingLbPairKeys = new Set(
    matchingLbPairs.map(({ publicKey }) => publicKey),
  );
  const matchingLimitOrders = limitOrders.filter((lo) =>
    matchingLbPairKeys.has(lo.lbPair()),
  );

  const reserveAndMintKeys = matchingLbPairs.flatMap(({ lbPair }) => [
    lbPair.reserveX,
    lbPair.reserveY,
    lbPair.tokenXMint,
    lbPair.tokenYMint,
  ]);
  const binArrayKeys = await getBinArrayKeys(
    matchingLimitOrders,
    programAddress,
  );

  const [clockAccInfo, ...rest] = await chunkedGetMultipleAccountInfos(rpc, [
    SYSVAR_CLOCK_ADDRESS,
    ...binArrayKeys,
    ...reserveAndMintKeys,
  ]);

  const binArraysAccInfo = rest.slice(0, binArrayKeys.length);
  const reserveAndMintAccInfo = rest.slice(binArrayKeys.length);

  const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

  const binArrayMap = new Map<string, BinArray>();
  binArrayKeys.forEach((binArrayPubkey, i) => {
    const accInfo = binArraysAccInfo[i];
    if (accInfo.exists) {
      binArrayMap.set(binArrayPubkey, decodeBinArray(accInfo).data);
    }
  });

  const mintAccounts = new Map<Address, EncodedAccount>();
  matchingLbPairs.forEach(({ lbPair }, i) => {
    [lbPair.tokenXMint, lbPair.tokenYMint].forEach((mint, side) => {
      const account = reserveAndMintAccInfo[i * 4 + 2 + side];
      if (account.exists) {
        mintAccounts.set(mint, account);
      }
    });
  });

  const mintHookAccountsMap =
    await getMultipleMintsExtraAccountMetasForTransferHook(
      rpc,
      Array.from(mintAccounts, ([mintAddress, mintAccountInfo]) => ({
        mintAddress,
        mintAccountInfo,
      })),
    );

  const toTokenReserve = (
    mint: Account<Mint>,
    reserve: Address,
    amount: bigint,
    owner: Address,
  ): TokenReserve => ({
    publicKey: mint.address,
    reserve,
    amount,
    mint,
    owner,
    transferHookAccountMetas: mintHookAccountsMap.get(mint.address) ?? [],
  });

  const lbPairInfos = new Map(
    matchingLbPairs.map(({ publicKey, lbPair }, i) => {
      const [reserveXAccount, reserveYAccount, mintXAccount, mintYAccount] =
        reserveAndMintAccInfo.slice(i * 4, i * 4 + 4);

      if (!reserveXAccount.exists || !reserveYAccount.exists) {
        throw new Error(`Reserve account for LB Pair ${publicKey} not found`);
      }
      if (!mintXAccount.exists || !mintYAccount.exists) {
        throw new Error(`Mint account for LB Pair ${publicKey} not found`);
      }

      const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPair);
      const tokenX = toTokenReserve(
        decodeMint(mintXAccount),
        lbPair.reserveX,
        decodeToken(reserveXAccount).data.amount,
        tokenXProgram,
      );
      const tokenY = toTokenReserve(
        decodeMint(mintYAccount),
        lbPair.reserveY,
        decodeToken(reserveYAccount).data.amount,
        tokenYProgram,
      );

      return [publicKey, { lbPair, tokenX, tokenY }] as const;
    }),
  );

  const limitOrdersMap = new Map<string, LimitOrderInfo>();

  for (const lo of limitOrders) {
    const lbPairKey = lo.lbPair();
    const info = lbPairInfos.get(lbPairKey);
    if (!info) continue;
    const { lbPair, tokenX, tokenY } = info;

    const entry: ParsedLimitOrderWithPubkey = {
      publicKey: lo.address(),
      limitOrderData: await lo.parseInfo(
        programAddress,
        lbPair,
        tokenX.mint,
        tokenY.mint,
        clock,
        binArrayMap,
      ),
    };

    const existing = limitOrdersMap.get(lbPairKey);
    if (existing) {
      existing.limitOrders.push(entry);
    } else {
      limitOrdersMap.set(lbPairKey, {
        publicKey: lbPairKey,
        lbPair,
        tokenX,
        tokenY,
        limitOrders: [entry],
      });
    }
  }

  return limitOrdersMap;
}

async function getBinArrayKeys(
  limitOrders: ILimitOrder[],
  programAddress: Address,
): Promise<Address[]> {
  const binArrayKeys = new Set<Address>();
  await Promise.all(
    limitOrders.map(async (lo) => {
      for (const key of await lo.getBinArrayKeysCoverage(programAddress)) {
        binArrayKeys.add(key);
      }
    }),
  );
  return [...binArrayKeys];
}

async function parseLimitOrders(
  dlmm: DLMM,
  limitOrders: ILimitOrder[],
): Promise<ParsedLimitOrderWithPubkey[]> {
  const binArrayKeys = await getBinArrayKeys(limitOrders, dlmm.programAddress);
  const [lbPairAccInfo, clockAccInfo, ...binArraysAccInfo] =
    await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      dlmm.pubkey,
      SYSVAR_CLOCK_ADDRESS,
      ...binArrayKeys,
    ]);

  const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);
  const lbPairState = decodeLbPair(existingAccount(lbPairAccInfo)).data;
  const binArrayMap = new Map<string, BinArray>(
    binArraysAccInfo.map((account, i) => [
      binArrayKeys[i],
      decodeBinArray(existingAccount(account)).data,
    ]),
  );

  return Promise.all(
    limitOrders.map(async (lo) => ({
      publicKey: lo.address(),
      limitOrderData: await lo.parseInfo(
        dlmm.programAddress,
        lbPairState,
        dlmm.tokenX.mint,
        dlmm.tokenY.mint,
        clock,
        binArrayMap,
      ),
    })),
  );
}

export async function getLimitOrderByUserAndLbPair(
  dlmm: DLMM,
  userPubKey: Address,
): Promise<ParsedLimitOrderWithPubkey[]> {
  const limitOrderAccounts = await chunkedGetProgramAccounts(
    dlmm.rpc,
    dlmm.programAddress,
    [
      limitOrderFilter(),
      limitOrderOwnerFilter(userPubKey),
      limitOrderLbPairFilter(dlmm.pubkey),
    ],
  );

  return parseLimitOrders(
    dlmm,
    limitOrderAccounts.map(({ pubkey, account }) =>
      wrapLimitOrder(pubkey, account),
    ),
  );
}

export async function getLimitOrder(
  dlmm: DLMM,
  limitOrder: Address,
): Promise<ParsedLimitOrderWithPubkey> {
  const account = await fetchEncodedAccount(dlmm.rpc, limitOrder);
  const [parsedLimitOrder] = await parseLimitOrders(dlmm, [
    wrapLimitOrder(limitOrder, existingAccount(account)),
  ]);
  return parsedLimitOrder;
}

export async function quoteCreateLimitOrder(
  dlmm: DLMM,
  { bins, relativeBin }: QuoteCreateLimitOrderParams,
) {
  const binCount = bins.length;

  if (binCount <= 0 || binCount > Number(MAX_BIN_PER_LIMIT_ORDER)) {
    throw new Error(
      `Bin count must be between 1 and ${Number(MAX_BIN_PER_LIMIT_ORDER)}`,
    );
  }

  if (new Set(bins.map(({ id }) => id)).size !== binCount) {
    throw new Error("Bin IDs must be unique");
  }

  const resolvedBinIds = bins.map((bin) =>
    relativeBin == null ? bin.id : bin.id + relativeBin.activeId,
  );

  const { binArrayBitmapExtension, binArrayAccountMetas } =
    await getBinArrayInfoForNonContiguousBinIds(
      resolvedBinIds,
      dlmm.programAddress,
      dlmm.pubkey,
    );

  const limitOrderAccountSize =
    8 + LIMIT_ORDER_MIN_SIZE + binCount * LIMIT_ORDER_BIN_DATA_SIZE;
  const [limitOrderCost, binArrayRent, bitmapExtensionRent] =
    await getRentExemptions(dlmm.rpc, [
      limitOrderAccountSize,
      getBinArraySize(),
      getBinArrayBitmapExtensionSize(),
    ]);

  const binArrayPubkeys = binArrayAccountMetas.map((acc) => acc.address);
  const accountsToFetch = [...binArrayPubkeys];
  if (binArrayBitmapExtension !== null) {
    accountsToFetch.push(binArrayBitmapExtension);
  }

  const accounts = await chunkedGetMultipleAccountInfos(
    dlmm.rpc,
    accountsToFetch,
  );

  const uninitializedBinArrayCount = accounts
    .slice(0, binArrayPubkeys.length)
    .filter((acc) => !acc.exists).length;

  let bitmapExtensionCost = 0;
  if (
    binArrayBitmapExtension !== null &&
    !accounts[binArrayPubkeys.length].exists
  ) {
    bitmapExtensionCost = Number(bitmapExtensionRent) / LAMPORTS_PER_SOL;
  }

  const binArrayCost =
    (uninitializedBinArrayCount * Number(binArrayRent)) / LAMPORTS_PER_SOL;

  return {
    limitOrderCost: Number(limitOrderCost) / LAMPORTS_PER_SOL,
    binArraysCount: uninitializedBinArrayCount,
    binArrayCost,
    bitmapExtensionCost,
  };
}

export async function placeLimitOrder(
  dlmm: DLMM,
  { owner, payer, sender, limitOrder, params }: PlaceLimitOrderParams,
): Promise<{ instructions: Instruction[] }> {
  const isAskSide = Boolean(params.isAskSide);

  const relativeBin = isOption(params.relativeBin)
    ? unwrapOption(params.relativeBin)
    : params.relativeBin;
  const resolvedBinIds = params.bins.flatMap((bin) => {
    if (relativeBin == null) return [bin.id];

    const { activeId, maxActiveBinSlippage } = relativeBin;
    const lowerBinId = Math.max(
      bin.id + activeId - maxActiveBinSlippage,
      dlmm.lbPair.parameters.minBinId,
    );
    const upperBinId = Math.min(
      bin.id + activeId + maxActiveBinSlippage,
      dlmm.lbPair.parameters.maxBinId,
    );
    const binIds: number[] = [];
    for (
      let index = binIdToBinArrayIndex(lowerBinId);
      index <= binIdToBinArrayIndex(upperBinId);
      index++
    ) {
      binIds.push(getBinArrayLowerUpperBinId(index)[0]);
    }
    return binIds;
  });

  const required = await getBinArrayInfoForNonContiguousBinIds(
    relativeBin == null
      ? resolvedBinIds
      : params.bins.map((bin) => bin.id + relativeBin.activeId),
    dlmm.programAddress,
    dlmm.pubkey,
  );
  const slippageWindow = await getBinArrayInfoForNonContiguousBinIds(
    resolvedBinIds,
    dlmm.programAddress,
    dlmm.pubkey,
  );

  const requiredBinArrayIndexes = new Set(required.binArrayIndexes);
  const passedBinArrays = (
    await fetchBinArrayExistence(
      dlmm.rpc,
      dlmm.pubkey,
      dlmm.programAddress,
      slippageWindow.binArrayIndexes,
    )
  ).filter(({ index, exists }) => exists || requiredBinArrayIndexes.has(index));
  const binArrayBitmapExtension =
    required.binArrayBitmapExtension ??
    (passedBinArrays.some(({ index }) => isOverflowDefaultBinArrayBitmap(index))
      ? dlmm.binArrayBitmapExtension?.publicKey
      : undefined);

  const preInstructions: Instruction[] = passedBinArrays
    .filter(({ exists }) => !exists)
    .map((binArray) => initializeBinArrayInstruction(dlmm, binArray, payer));
  const postInstructions: Instruction[] = [];

  if (
    required.binArrayBitmapExtension !== null &&
    !dlmm.binArrayBitmapExtension
  ) {
    preInstructions.push(
      initializeBitmapExtensionInstruction(
        dlmm,
        required.binArrayBitmapExtension,
        payer,
      ),
    );
  }

  const depositToken = isAskSide ? dlmm.tokenX : dlmm.tokenY;
  const tokenMint = depositToken.publicKey;
  const tokenProgram = depositToken.owner;
  const transferHookAccounts = await resolveTokenTransferHook(
    dlmm,
    depositToken,
    "toPool",
    sender.address,
  );
  const slices: RemainingAccountsInfoSlice[] = [
    {
      accountsType: {
        __kind: isAskSide ? "TransferHookX" : "TransferHookY",
      },
      length: transferHookAccounts.length,
    },
  ];

  const [userTokenAddress] = await findAssociatedTokenPda({
    mint: tokenMint,
    owner: sender.address,
    tokenProgram,
  });

  if (tokenMint === NATIVE_MINT && !dlmm.opt?.skipSolWrappingOperation) {
    const totalAmount = params.bins.reduce(
      (acc, { amount }) => acc + BigInt(amount),
      0n,
    );

    preInstructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer,
        ata: userTokenAddress,
        owner: sender.address,
        mint: NATIVE_MINT,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      }),
    );

    preInstructions.push(
      ...wrapSOLInstruction(sender, userTokenAddress, totalAmount),
    );
    postInstructions.push(await unwrapSOLInstruction(sender));
  }

  const placeLimitOrderIx = getPlaceLimitOrderInstruction(
    {
      lbPair: dlmm.pubkey,
      binArrayBitmapExtension,
      reserve: depositToken.reserve,
      tokenMint,
      tokenProgram,
      limitOrder,
      userToken: userTokenAddress,
      sender,
      payer,
      owner,
      ...(await getEventAccounts(dlmm)),
      params: {
        ...params,
        // The program takes the bins in ascending order
        bins: [...params.bins].sort((a, b) => a.id - b.id),
        relativeBin: params.relativeBin ?? null,
        padding: new Uint8Array(16),
      },
      remainingAccountsInfo: {
        slices,
      },
    },
    { programAddress: dlmm.programAddress },
  );

  return {
    instructions: [
      ...preInstructions,
      withRemainingAccounts(placeLimitOrderIx, [
        ...transferHookAccounts,
        ...passedBinArrays.map(({ address }) => toWritable(address)),
      ]),
      ...postInstructions,
    ],
  };
}

export async function cancelLimitOrder(
  dlmm: DLMM,
  { limitOrderPubkey, owner, rentReceiver, binIds }: CancelLimitOrderParams,
) {
  const sortedBinIds = [...binIds].sort((a, b) => a - b);

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(owner.address, "fromPool", "fromPool");

  const { binArrayAccountMetas, binArrayBitmapExtension } =
    await getBinArrayInfoForNonContiguousBinIds(
      sortedBinIds,
      dlmm.programAddress,
      dlmm.pubkey,
    );

  const preInstructions: Instruction[] = [];
  const postInstructions: Instruction[] = [];

  const [userTokenX] = await findAssociatedTokenPda({
    mint: dlmm.tokenX.mint.address,
    owner: owner.address,
    tokenProgram: dlmm.tokenX.owner,
  });
  const [userTokenY] = await findAssociatedTokenPda({
    mint: dlmm.tokenY.mint.address,
    owner: owner.address,
    tokenProgram: dlmm.tokenY.owner,
  });

  // The order can fill before the transaction lands, so both token accounts must exist
  for (const [token, userToken] of [
    [dlmm.tokenX, userTokenX],
    [dlmm.tokenY, userTokenY],
  ] as const) {
    const isSol = token.mint.address === NATIVE_MINT;
    if (isSol && dlmm.opt?.skipSolWrappingOperation) continue;

    preInstructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: owner,
        ata: userToken,
        owner: owner.address,
        mint: token.mint.address,
        tokenProgram: token.owner,
      }),
    );
    if (isSol) {
      postInstructions.push(await unwrapSOLInstruction(owner));
    }
  }

  postInstructions.push(
    await getCloseInstruction(dlmm, {
      limitOrder: limitOrderPubkey,
      owner,
      rentReceiver,
    }),
  );

  const cancelLimitOrderIx = getCancelLimitOrderInstruction(
    {
      lbPair: dlmm.pubkey,
      ...getTokenAccounts(dlmm),
      binArrayBitmapExtension: binArrayBitmapExtension ?? undefined,
      limitOrder: limitOrderPubkey,
      ownerTokenX: userTokenX,
      ownerTokenY: userTokenY,
      owner,
      memoProgram: MEMO_PROGRAM_ID,
      ...(await getEventAccounts(dlmm)),
      bins: sortedBinIds,
      remainingAccountsInfo: {
        slices,
      },
    },
    { programAddress: dlmm.programAddress },
  );

  return {
    instructions: [
      ...preInstructions,
      withRemainingAccounts(cancelLimitOrderIx, [
        ...transferHookAccounts,
        ...binArrayAccountMetas,
      ]),
      ...postInstructions,
    ],
  };
}

async function getCloseInstruction(
  dlmm: DLMM,
  { limitOrder, owner, rentReceiver }: CloseLimitOrderIfEmptyParams,
) {
  return getCloseLimitOrderIfEmptyInstruction(
    {
      limitOrder,
      owner,
      rentReceiver,
      ...(await getEventAccounts(dlmm)),
    },
    { programAddress: dlmm.programAddress },
  );
}

export async function closeLimitOrderIfEmpty(
  dlmm: DLMM,
  params: CloseLimitOrderIfEmptyParams,
) {
  return { instructions: [await getCloseInstruction(dlmm, params)] };
}
