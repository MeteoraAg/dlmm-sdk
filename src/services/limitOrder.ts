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
  AccountMeta,
  AccountRole,
  Address,
  address,
  assertAccountExists,
  type EncodedAccount,
  fetchEncodedAccount,
  Instruction,
  isOption,
  type MaybeEncodedAccount,
  TransactionSigner,
  unwrapOption,
} from "@solana/kit";
import {
  BIN_ARRAY_BITMAP_FEE,
  BIN_ARRAY_FEE,
  LAMPORTS_PER_SOL,
  MAX_BIN_PER_LIMIT_ORDER,
  NATIVE_MINT,
} from "../constants";
import { type DLMM } from "../dlmm";
import {
  decodeBinArray,
  decodeLbPair,
  getCancelLimitOrderInstruction,
  getCloseLimitOrderIfEmptyInstruction,
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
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
import { deriveEventAuthority } from "../helpers/derive";
import { getTokenProgramId } from "../helpers/lbPair";
import { ILimitOrder, wrapLimitOrder } from "../helpers/limitOrder";
import { unwrapSOLInstruction, wrapSOLInstruction } from "../helpers/token";
import { getMultipleMintsExtraAccountMetasForTransferHook } from "../helpers/token2022";
import { getProgramAddress, Opt } from "../helpers/utils";
import {
  Bin,
  BinArray,
  Clock,
  ClockLayout,
  DlmmRpc,
  LbPair,
  LIMIT_ORDER_BIN_DATA_SIZE,
  LIMIT_ORDER_MIN_SIZE,
  LimitOrderInfo,
  MEMO_PROGRAM_ID,
  ParsedLimitOrderWithPubkey,
  RemainingAccountsInfoSlice,
  TokenReserve,
} from "../types";
import { resolveTokenTransferHook } from "./transferHook";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);
function existingAccount(account: MaybeEncodedAccount): EncodedAccount {
  assertAccountExists(account);
  return account;
}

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

  const limitOrderWrappers: ILimitOrder[] = limitOrderAccounts.map(
    ({ pubkey, account }) => wrapLimitOrder(pubkey, account),
  );

  if (limitOrderWrappers.length === 0) {
    return new Map();
  }

  const lbPairKeys = Array.from(
    new Set(limitOrderWrappers.map((lo) => lo.lbPair())),
  );

  const lbPairAccInfos = await chunkedGetMultipleAccountInfos(rpc, lbPairKeys);

  const lbPairMap = new Map<string, LbPair>();
  lbPairKeys.forEach((lbPairPubkey, i) => {
    const accInfo = lbPairAccInfos[i];
    if (!accInfo.exists) {
      throw new Error(`LB Pair account ${lbPairPubkey} not found`);
    }
    lbPairMap.set(lbPairPubkey, decodeLbPair(accInfo).data);
  });

  const targetMint = tokenMint;
  const matchingLbPairKeys = lbPairKeys.filter((lbPairPubkey) => {
    const lbPairState = lbPairMap.get(lbPairPubkey);
    return (
      lbPairState.tokenXMint === targetMint ||
      lbPairState.tokenYMint === targetMint
    );
  });

  if (matchingLbPairKeys.length === 0) {
    return new Map();
  }

  const matchingLbPairSet = new Set(matchingLbPairKeys);

  const matchingLimitOrders = limitOrderWrappers.filter((lo) =>
    matchingLbPairSet.has(lo.lbPair()),
  );

  const reserveAndMintKeys = matchingLbPairKeys
    .map((lbPairPubkey) => {
      const { reserveX, reserveY, tokenXMint, tokenYMint } =
        lbPairMap.get(lbPairPubkey);
      return [reserveX, reserveY, tokenXMint, tokenYMint];
    })
    .flat();

  const binArrayPubkeySet = new Set<Address>();
  await Promise.all(
    matchingLimitOrders.map(async (lo) => {
      (await lo.getBinArrayKeysCoverage(programAddress)).forEach((key) => {
        binArrayPubkeySet.add(key);
      });
    }),
  );
  const binArrayKeys = Array.from(binArrayPubkeySet);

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

  const seenMints = new Set<string>();
  const mintsWithAccount = matchingLbPairKeys
    .flatMap((lbPairPubkey, idx) => {
      const { tokenXMint, tokenYMint } = lbPairMap.get(lbPairPubkey);
      const index = idx * 4;
      return [
        {
          mintAddress: tokenXMint,
          mintAccountInfo: reserveAndMintAccInfo[index + 2],
        },
        {
          mintAddress: tokenYMint,
          mintAccountInfo: reserveAndMintAccInfo[index + 3],
        },
      ];
    })
    .filter(
      (
        mint,
      ): mint is {
        mintAddress: Address;
        mintAccountInfo: Extract<MaybeEncodedAccount, { exists: true }>;
      } => {
        if (!mint.mintAccountInfo.exists || seenMints.has(mint.mintAddress)) {
          return false;
        }
        seenMints.add(mint.mintAddress);
        return true;
      },
    );

  const mintHookAccountsMap =
    await getMultipleMintsExtraAccountMetasForTransferHook(
      rpc,
      mintsWithAccount,
    );

  const lbPairTokenMap = new Map<
    string,
    {
      tokenX: TokenReserve;
      tokenY: TokenReserve;
      mintX: Account<Mint>;
      mintY: Account<Mint>;
    }
  >();

  matchingLbPairKeys.forEach((lbPairPubkey, idx) => {
    const index = idx * 4;
    const reserveXAccount = reserveAndMintAccInfo[index];
    const reserveYAccount = reserveAndMintAccInfo[index + 1];
    const mintXAccount = reserveAndMintAccInfo[index + 2];
    const mintYAccount = reserveAndMintAccInfo[index + 3];

    if (!reserveXAccount.exists || !reserveYAccount.exists) {
      throw new Error(`Reserve account for LB Pair ${lbPairPubkey} not found`);
    }
    if (!mintXAccount.exists || !mintYAccount.exists) {
      throw new Error(`Mint account for LB Pair ${lbPairPubkey} not found`);
    }

    const lbPairState = lbPairMap.get(lbPairPubkey);
    const reserveAccX = decodeToken(reserveXAccount).data;
    const reserveAccY = decodeToken(reserveYAccount).data;

    const mintX = decodeMint(mintXAccount);
    const mintY = decodeMint(mintYAccount);

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairState);

    const tokenX: TokenReserve = {
      publicKey: lbPairState.tokenXMint,
      reserve: lbPairState.reserveX,
      amount: reserveAccX.amount,
      mint: mintX,
      owner: tokenXProgram,
      transferHookAccountMetas:
        mintHookAccountsMap.get(lbPairState.tokenXMint) ?? [],
    };

    const tokenY: TokenReserve = {
      publicKey: lbPairState.tokenYMint,
      reserve: lbPairState.reserveY,
      amount: reserveAccY.amount,
      mint: mintY,
      owner: tokenYProgram,
      transferHookAccountMetas:
        mintHookAccountsMap.get(lbPairState.tokenYMint) ?? [],
    };

    lbPairTokenMap.set(lbPairPubkey, {
      tokenX,
      tokenY,
      mintX,
      mintY,
    });
  });

  const limitOrdersMap = new Map<string, LimitOrderInfo>();

  for (const lo of matchingLimitOrders) {
    const lbPairKey = lo.lbPair();
    const lbPairState = lbPairMap.get(lbPairKey);
    const { tokenX, tokenY, mintX, mintY } = lbPairTokenMap.get(lbPairKey);

    const parsedLo = await lo.parseInfo(
      programAddress,
      lbPairState,
      mintX,
      mintY,
      clock,
      binArrayMap,
    );

    const entry: ParsedLimitOrderWithPubkey = {
      publicKey: lo.address(),
      limitOrderData: parsedLo,
    };

    const existing = limitOrdersMap.get(lbPairKey);
    if (existing) {
      existing.limitOrders.push(entry);
    } else {
      limitOrdersMap.set(lbPairKey, {
        publicKey: lo.lbPair(),
        lbPair: lbPairState,
        tokenX,
        tokenY,
        limitOrders: [entry],
      });
    }
  }

  return limitOrdersMap;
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

  const limitOrders: ILimitOrder[] = limitOrderAccounts.map(
    ({ account, pubkey }) => {
      return wrapLimitOrder(pubkey, account);
    },
  );

  const binArrayPubkeysSet = new Set<Address>();

  await Promise.all(
    limitOrders.map(async (lo) => {
      const binArrayPubkeys = await lo.getBinArrayKeysCoverage(
        dlmm.programAddress,
      );

      binArrayPubkeys.forEach((key) => {
        binArrayPubkeysSet.add(key);
      });
    }),
  );

  const binArrayPubkeyArrays = Array.from(binArrayPubkeysSet);

  const lbPairAndBinArrays = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
    dlmm.pubkey,
    SYSVAR_CLOCK_ADDRESS,
    ...binArrayPubkeyArrays,
  ]);

  const [lbPairAccInfo, clockAccInfo, ...binArraysAccInfo] = lbPairAndBinArrays;

  const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);
  const lbPairState = decodeLbPair(existingAccount(lbPairAccInfo)).data;

  const binArrayMap = new Map<string, BinArray>();

  for (let i = 0; i < binArraysAccInfo.length; i++) {
    const binArrayPubkey = binArrayPubkeyArrays[i];
    const binArrayAccInfo = binArraysAccInfo[i];
    const binArrayState = decodeBinArray(existingAccount(binArrayAccInfo)).data;
    binArrayMap.set(binArrayPubkey, binArrayState);
  }

  const parsedLimitOrder: ParsedLimitOrderWithPubkey[] = await Promise.all(
    limitOrders.map(async (lo) => {
      const parsedLo = await lo.parseInfo(
        dlmm.programAddress,
        lbPairState,
        dlmm.tokenX.mint,
        dlmm.tokenY.mint,
        clock,
        binArrayMap,
      );

      return {
        publicKey: lo.address(),
        limitOrderData: parsedLo,
      };
    }),
  );

  return parsedLimitOrder;
}

export async function getLimitOrder(
  dlmm: DLMM,
  limitOrder: Address,
): Promise<ParsedLimitOrderWithPubkey> {
  const limitOrderAccount = await fetchEncodedAccount(dlmm.rpc, limitOrder);

  const limitOrderState = wrapLimitOrder(
    limitOrder,
    existingAccount(limitOrderAccount),
  );

  const binArrayPubkeyArrays = await limitOrderState.getBinArrayKeysCoverage(
    dlmm.programAddress,
  );

  const lbPairAndBinArrays = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
    dlmm.pubkey,
    SYSVAR_CLOCK_ADDRESS,
    ...binArrayPubkeyArrays,
  ]);

  const [lbPairAccInfo, clockAccInfo, ...binArraysAccInfo] = lbPairAndBinArrays;

  const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);
  const lbPairState = decodeLbPair(existingAccount(lbPairAccInfo)).data;

  const binArrayMap = new Map<string, BinArray>();

  for (let i = 0; i < binArraysAccInfo.length; i++) {
    const binArrayPubkey = binArrayPubkeyArrays[i];
    const binArrayAccInfo = binArraysAccInfo[i];
    const binArrayState = decodeBinArray(existingAccount(binArrayAccInfo)).data;
    binArrayMap.set(binArrayPubkey, binArrayState);
  }

  const parsedLo = await limitOrderState.parseInfo(
    dlmm.programAddress,
    lbPairState,
    dlmm.tokenX.mint,
    dlmm.tokenY.mint,
    clock,
    binArrayMap,
  );

  return {
    publicKey: limitOrder,
    limitOrderData: parsedLo,
  };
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

  const requireBitmapExtension = binArrayBitmapExtension !== null;

  const limitOrderAccountSize =
    8 + LIMIT_ORDER_MIN_SIZE + binCount * LIMIT_ORDER_BIN_DATA_SIZE;
  const limitOrderCost = await dlmm.rpc
    .getMinimumBalanceForRentExemption(BigInt(limitOrderAccountSize))
    .send();

  const binArrayPubkeys = binArrayAccountMetas.map((acc) => acc.address);
  const accountsToFetch = [...binArrayPubkeys];

  if (requireBitmapExtension) {
    accountsToFetch.push(binArrayBitmapExtension);
  }

  const accounts = await chunkedGetMultipleAccountInfos(
    dlmm.rpc,
    accountsToFetch,
  );

  const binArrayAccounts = accounts.splice(0, binArrayPubkeys.length);
  const bitmapExtensionAccount = accounts.splice(0, accounts.length).pop();

  const uninitializedBinArrayCount = binArrayAccounts.filter(
    (acc) => !acc.exists,
  ).length;

  let bitmapExtensionCost = 0;
  if (requireBitmapExtension && !bitmapExtensionAccount.exists) {
    bitmapExtensionCost = BIN_ARRAY_BITMAP_FEE;
  }

  const binArrayCost = uninitializedBinArrayCount * BIN_ARRAY_FEE;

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
  const binArrayAccountMetas: AccountMeta[] = passedBinArrays.map(
    ({ address }) => ({ address, role: AccountRole.WRITABLE }),
  );
  const binArrayBitmapExtension = passedBinArrays.some(({ index }) =>
    isOverflowDefaultBinArrayBitmap(index),
  )
    ? slippageWindow.binArrayBitmapExtension
    : null;

  const preInstructions: Instruction[] = passedBinArrays
    .filter(({ exists }) => !exists)
    .map(({ index, address }) =>
      getInitializeBinArrayInstruction(
        {
          binArray: address,
          funder: payer,
          lbPair: dlmm.pubkey,
          index,
        },
        { programAddress: dlmm.programAddress },
      ),
    );
  const postInstructions: Instruction[] = [];

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  if (
    required.binArrayBitmapExtension !== null &&
    !dlmm.binArrayBitmapExtension
  ) {
    const initializeBitmapExtensionIx =
      getInitializeBinArrayBitmapExtensionInstruction(
        {
          binArrayBitmapExtension: required.binArrayBitmapExtension,
          funder: payer,
          lbPair: dlmm.pubkey,
        },
        { programAddress: dlmm.programAddress },
      );

    preInstructions.push(initializeBitmapExtensionIx);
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

    // Create ATA if it doesnt exist
    preInstructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer,
        ata: userTokenAddress,
        owner: sender.address,
        mint: NATIVE_MINT,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      }),
    );

    const wrapSOLIxX = wrapSOLInstruction(
      sender,
      userTokenAddress,
      totalAmount,
    );
    preInstructions.push(...wrapSOLIxX);

    const unwrapSOLIX = await unwrapSOLInstruction(sender);
    postInstructions.push(unwrapSOLIX);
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
      eventAuthority,
      program: dlmm.programAddress,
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
      {
        ...placeLimitOrderIx,
        accounts: [
          ...placeLimitOrderIx.accounts,
          ...transferHookAccounts,
          ...binArrayAccountMetas,
        ],
      },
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

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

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

  // cancel_limit_order always loads owner_token_x and owner_token_y; ensure both ATAs exist

  if (dlmm.tokenX.mint.address === NATIVE_MINT) {
    if (!dlmm.opt?.skipSolWrappingOperation) {
      preInstructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer: owner,
          ata: userTokenX,
          owner: owner.address,
          mint: dlmm.tokenX.mint.address,
          tokenProgram: dlmm.tokenX.owner,
        }),
      );

      postInstructions.push(await unwrapSOLInstruction(owner));
    }
  } else {
    preInstructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: owner,
        ata: userTokenX,
        owner: owner.address,
        mint: dlmm.tokenX.mint.address,
        tokenProgram: dlmm.tokenX.owner,
      }),
    );
  }

  if (dlmm.tokenY.mint.address === NATIVE_MINT) {
    if (!dlmm.opt?.skipSolWrappingOperation) {
      preInstructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer: owner,
          ata: userTokenY,
          owner: owner.address,
          mint: dlmm.tokenY.mint.address,
          tokenProgram: dlmm.tokenY.owner,
        }),
      );

      postInstructions.push(await unwrapSOLInstruction(owner));
    }
  } else {
    preInstructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: owner,
        ata: userTokenY,
        owner: owner.address,
        mint: dlmm.tokenY.mint.address,
        tokenProgram: dlmm.tokenY.owner,
      }),
    );
  }

  const closeLimitOrderIx = getCloseLimitOrderIfEmptyInstruction(
    {
      limitOrder: limitOrderPubkey,
      owner,
      rentReceiver,
      eventAuthority,
      program: dlmm.programAddress,
    },
    { programAddress: dlmm.programAddress },
  );

  postInstructions.push(closeLimitOrderIx);

  const cancelLimitOrderIx = getCancelLimitOrderInstruction(
    {
      lbPair: dlmm.pubkey,
      reserveX: dlmm.lbPair.reserveX,
      reserveY: dlmm.lbPair.reserveY,
      binArrayBitmapExtension,
      tokenXMint: dlmm.tokenX.mint.address,
      tokenYMint: dlmm.tokenY.mint.address,
      limitOrder: limitOrderPubkey,
      ownerTokenX: userTokenX,
      ownerTokenY: userTokenY,
      owner,
      tokenXProgram: dlmm.tokenX.owner,
      tokenYProgram: dlmm.tokenY.owner,
      memoProgram: MEMO_PROGRAM_ID,
      eventAuthority,
      program: dlmm.programAddress,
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
      {
        ...cancelLimitOrderIx,
        accounts: [
          ...cancelLimitOrderIx.accounts,
          ...transferHookAccounts,
          ...binArrayAccountMetas,
        ],
      },
      ...postInstructions,
    ],
  };
}

export async function closeLimitOrderIfEmpty(
  dlmm: DLMM,
  { limitOrder, owner, rentReceiver }: CloseLimitOrderIfEmptyParams,
) {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const closeLimitOrderIx = getCloseLimitOrderIfEmptyInstruction(
    {
      limitOrder,
      owner,
      rentReceiver,
      eventAuthority,
      program: dlmm.programAddress,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [closeLimitOrderIx] };
}
