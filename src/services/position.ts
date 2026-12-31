import Decimal from "decimal.js";
import {
  decodeMint,
  decodeToken,
  findAssociatedTokenPda,
  type Mint,
} from "@solana-program/token-2022";
import {
  type Account,
  AccountRole,
  Address,
  address,
  assertAccountExists,
  type EncodedAccount,
  fetchEncodedAccount,
  getAddressDecoder,
  Instruction,
  type MaybeEncodedAccount,
  TransactionSigner,
} from "@solana/kit";
import {
  BIN_ARRAY_BITMAP_FEE,
  BIN_ARRAY_FEE,
  DEFAULT_ADDRESS,
  DEFAULT_BIN_PER_POSITION,
  LAMPORTS_PER_SOL,
  MAX_BINS_PER_POSITION,
  MAX_RESIZE_LENGTH,
  POSITION_FEE,
  POSITION_MAX_LENGTH,
  SCALE_OFFSET,
} from "../constants";
import { type DLMM } from "../dlmm";
import {
  decodeBinArray,
  decodeLbPair,
  getClosePosition2Instruction,
  getClosePositionIfEmptyInstruction,
  getDecreasePositionLengthInstruction,
  getIncreasePositionLengthInstruction,
  getInitializePositionByOperatorInstruction,
  getInitializePositionInstruction,
  getSetPermissionlessOperationBitsInstruction,
} from "../generated";
import {
  positionLbPairFilter,
  positionOwnerFilter,
  positionV2Filter,
} from "../helpers/accountFilters";
import {
  chunkedGetMultipleAccountInfos,
  chunkedGetProgramAccounts,
} from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { deriveEventAuthority, derivePosition } from "../helpers/derive";
import { getTokenProgramId, isSupportLimitOrder } from "../helpers/lbPair";
import {
  getBinArrayIndexesCoverage,
  getExtendedPositionBinCount,
  getPositionExpandRentExemption,
} from "../helpers/position";
import { IPosition, wrapPosition } from "../helpers/positionWrapper";
import {
  calculateTransferFeeExcludedAmount,
  TokenScale,
} from "../helpers/token2022";
import {
  encodePositionPermissions,
  getProgramAddress,
  Opt,
} from "../helpers/utils";
import { mulShr, Rounding, wrappingSubU128 } from "../math/utils";
import {
  BinArray,
  BinLiquidity,
  Clock,
  ClockLayout,
  DlmmRpc,
  GetPositionsOpt,
  LbPair,
  LbPosition,
  PositionBinData,
  PositionData,
  PositionInfo,
  PositionPermission,
  PositionVersion,
  ResizeSide,
  TokenReserve,
  TQuoteCreatePositionParams,
} from "../types";
import {
  binArraysToBeCreate,
  createBinArraysIfNeeded,
  getBinsInRange,
} from "./bins";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);
const SYSVAR_RENT_ADDRESS = address(
  "SysvarRent111111111111111111111111111111111",
);
function existingAccount(account: MaybeEncodedAccount): EncodedAccount {
  assertAccountExists(account);
  return account;
}

export interface CreateEmptyPositionParams {
  positionPubKey: TransactionSigner;
  minBinId: number;
  maxBinId: number;
  user: TransactionSigner;
}

export interface ClosePositionIfEmptyParams {
  owner: TransactionSigner;
  position: LbPosition;
}

export interface ClosePositionParams {
  owner: TransactionSigner;
  position: LbPosition;
}

export interface InitializePositionByOperatorParams {
  lowerBinId: number;
  positionWidth: number;
  owner: Address;
  feeOwner: Address;
  operator: TransactionSigner;
  payer: TransactionSigner;
  base: TransactionSigner;
  lockReleasePoint: bigint;
}

export interface EnablePositionPermissionlessClaimFeeParams {
  position: Address;
  owner: TransactionSigner;
}

export async function getAllLbPairPositionsByUser(
  rpc: DlmmRpc,
  userPubKey: Address,
  opt?: Opt,
  getPositionsOpt?: GetPositionsOpt,
): Promise<Map<string, PositionInfo>> {
  const programAddress = getProgramAddress(opt);

  const positionsV2 = await chunkedGetProgramAccounts(
    rpc,
    programAddress,
    [positionV2Filter(), positionOwnerFilter(userPubKey)],
    getPositionsOpt?.chunkSize,
    getPositionsOpt?.onChunkFetched,
    getPositionsOpt?.isParallelExecution,
  );

  const positionWrappers: IPosition[] = [
    ...positionsV2.map((p) => wrapPosition(p.pubkey, p.account)),
  ];

  const binArrayPubkeySetV2 = new Set<Address>();
  const lbPairSetV2 = new Set<Address>();

  await Promise.all(
    positionWrappers.map(async (p) => {
      const binArrayKeys = await p.getBinArrayKeysCoverage(programAddress);
      binArrayKeys.forEach((binArrayKey) => {
        binArrayPubkeySetV2.add(binArrayKey);
      });
      lbPairSetV2.add(p.lbPair());
    }),
  );

  const binArrayPubkeyArrayV2 = Array.from(binArrayPubkeySetV2);
  const lbPairKeys = Array.from(lbPairSetV2);

  const [clockAccInfo, ...binArraysAccInfo] =
    await chunkedGetMultipleAccountInfos(rpc, [
      SYSVAR_CLOCK_ADDRESS,
      ...binArrayPubkeyArrayV2,
      ...lbPairKeys,
    ]);

  const positionBinArraysMapV2 = new Map();

  for (let i = 0; i < binArrayPubkeyArrayV2.length; i++) {
    const binArrayPubkey = binArrayPubkeyArrayV2[i];
    const binArrayAccInfoBufferV2 = binArraysAccInfo[i];
    if (binArrayAccInfoBufferV2.exists) {
      const binArrayAccInfo = decodeBinArray(binArrayAccInfoBufferV2).data;
      positionBinArraysMapV2.set(binArrayPubkey, binArrayAccInfo);
    }
  }

  const lbPairMap = new Map<string, LbPair>();
  for (let i = binArrayPubkeyArrayV2.length; i < binArraysAccInfo.length; i++) {
    const lbPairPubkey = lbPairKeys[i - binArrayPubkeyArrayV2.length];
    const lbPairAccInfoBufferV2 = binArraysAccInfo[i];
    if (!lbPairAccInfoBufferV2.exists)
      throw new Error(`LB Pair account ${lbPairPubkey} not found`);
    const lbPairAccInfo = decodeLbPair(lbPairAccInfoBufferV2).data;
    lbPairMap.set(lbPairPubkey, lbPairAccInfo);
  }

  const accountKeys = Array.from(lbPairMap.values())
    .map(({ reserveX, reserveY, tokenXMint, tokenYMint, rewardInfos }) => [
      reserveX,
      reserveY,
      tokenXMint,
      tokenYMint,
      rewardInfos[0].mint,
      rewardInfos[1].mint,
    ])
    .flat();

  const accountInfos = await chunkedGetMultipleAccountInfos(rpc, accountKeys);

  const lbPairReserveMap = new Map<
    string,
    { reserveX: bigint; reserveY: bigint }
  >();

  const lbPairMintMap = new Map<
    string,
    {
      mintX: Account<Mint>;
      mintY: Account<Mint>;
      rewardMint0: Account<Mint> | null;
      rewardMint1: Account<Mint> | null;
    }
  >();

  lbPairKeys.forEach((lbPair, idx) => {
    const index = idx * 6;
    const reserveXAccount = accountInfos[index];
    const reserveYAccount = accountInfos[index + 1];

    if (!reserveXAccount.exists || !reserveYAccount.exists)
      throw new Error(`Reserve account for LB Pair ${lbPair} not found`);

    const reserveAccX = decodeToken(reserveXAccount).data;
    const reserveAccY = decodeToken(reserveYAccount).data;

    lbPairReserveMap.set(lbPair, {
      reserveX: reserveAccX.amount,
      reserveY: reserveAccY.amount,
    });

    const mintXAccount = accountInfos[index + 2];
    const mintYAccount = accountInfos[index + 3];
    if (!mintXAccount.exists || !mintYAccount.exists)
      throw new Error(`Mint account for LB Pair ${lbPair} not found`);

    const mintX = decodeMint(mintXAccount);

    const mintY = decodeMint(mintYAccount);

    const rewardMint0Account = accountInfos[index + 4];
    const rewardMint1Account = accountInfos[index + 5];

    const lbPairState = lbPairMap.get(lbPair);

    let rewardMint0: Account<Mint> | null = null;
    let rewardMint1: Account<Mint> | null = null;

    if (lbPairState.rewardInfos[0].mint !== DEFAULT_ADDRESS) {
      rewardMint0 = decodeMint(existingAccount(rewardMint0Account));
    }

    if (lbPairState.rewardInfos[1].mint !== DEFAULT_ADDRESS) {
      rewardMint1 = decodeMint(existingAccount(rewardMint1Account));
    }

    lbPairMintMap.set(lbPair, {
      mintX,
      mintY,
      rewardMint0,
      rewardMint1,
    });
  });

  const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

  const positionsMap: Map<
    string,
    {
      publicKey: Address;
      lbPair: LbPair;
      tokenX: TokenReserve;
      tokenY: TokenReserve;
      lbPairPositionsData: Array<{
        publicKey: Address;
        positionData: PositionData;
        version: PositionVersion;
      }>;
    }
  > = new Map();

  for (const position of positionWrappers) {
    const lbPair = position.lbPair();
    const positionPubkey = position.address();
    const version = position.version();

    const lbPairAcc = lbPairMap.get(lbPair);
    const { mintX, mintY, rewardMint0, rewardMint1 } =
      lbPairMintMap.get(lbPair);

    const reserveXBalance = lbPairReserveMap.get(lbPair)?.reserveX ?? BigInt(0);
    const reserveYBalance = lbPairReserveMap.get(lbPair)?.reserveY ?? BigInt(0);

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairAcc);

    const tokenX: TokenReserve = {
      publicKey: lbPairAcc.tokenXMint,
      reserve: lbPairAcc.reserveX,
      amount: reserveXBalance,
      mint: mintX,
      owner: tokenXProgram,
      transferHookAccountMetas: [], // No need, the TokenReserve created just for processing position info, doesn't require any transaction
    };

    const tokenY: TokenReserve = {
      publicKey: lbPairAcc.tokenYMint,
      reserve: lbPairAcc.reserveY,
      amount: reserveYBalance,
      mint: mintY,
      owner: tokenYProgram,
      transferHookAccountMetas: [], // No need, the TokenReserve created just for processing position info, doesn't require any transaction
    };

    const positionData = await processPosition(
      programAddress,
      lbPairAcc,
      clock,
      position,
      mintX,
      mintY,
      rewardMint0,
      rewardMint1,
      positionBinArraysMapV2,
    );

    if (positionData) {
      positionsMap.set(lbPair, {
        publicKey: lbPair,
        lbPair: lbPairAcc,
        tokenX,
        tokenY,
        lbPairPositionsData: [
          ...(positionsMap.get(lbPair)?.lbPairPositionsData ?? []),
          {
            publicKey: positionPubkey,
            positionData,
            version,
          },
        ],
      });
    }
  }

  return positionsMap;
}

export async function getPositionsByUserAndTokenAddress(
  rpc: DlmmRpc,
  userPubKey: Address,
  tokenMint: Address,
  opt?: Opt,
  getPositionsOpt?: GetPositionsOpt,
): Promise<Map<string, PositionInfo>> {
  const allPositions = await getAllLbPairPositionsByUser(
    rpc,
    userPubKey,
    opt,
    getPositionsOpt,
  );

  const targetMint = tokenMint;
  const filteredPositions = new Map<string, PositionInfo>();

  for (const [lbPairKey, positionInfo] of allPositions) {
    const tokenXMint = positionInfo.lbPair.tokenXMint;
    const tokenYMint = positionInfo.lbPair.tokenYMint;

    if (tokenXMint === targetMint || tokenYMint === targetMint) {
      filteredPositions.set(lbPairKey, positionInfo);
    }
  }

  return filteredPositions;
}

export async function getPositionsByUserAndLbPair(
  dlmm: DLMM,
  userPubKey?: Address,
  getPositionsOpt?: GetPositionsOpt,
): Promise<{
  activeBin: BinLiquidity;
  userPositions: Array<LbPosition>;
}> {
  const promiseResults = await Promise.all([
    dlmm.getActiveBin(),
    userPubKey &&
      chunkedGetProgramAccounts(
        dlmm.rpc,
        dlmm.programAddress,
        [
          positionV2Filter(),
          positionOwnerFilter(userPubKey),
          positionLbPairFilter(dlmm.pubkey),
        ],
        getPositionsOpt?.chunkSize,
        getPositionsOpt?.onChunkFetched,
        getPositionsOpt?.isParallelExecution,
      ),
  ]);

  const [activeBin, positionsV2] = promiseResults;

  if (!activeBin) {
    throw new Error("Error fetching active bin");
  }

  if (!userPubKey) {
    return {
      activeBin,
      userPositions: [],
    };
  }

  const positions = [
    ...positionsV2.map((p) => wrapPosition(p.pubkey, p.account)),
  ];

  if (!positions) {
    throw new Error("Error fetching positions");
  }

  const binArrayPubkeySetV2 = new Set<Address>();
  await Promise.all(
    positions.map(async (position) => {
      const binArrayKeys = await position.getBinArrayKeysCoverage(
        dlmm.programAddress,
      );

      binArrayKeys.forEach((key) => {
        binArrayPubkeySetV2.add(key);
      });
    }),
  );

  const binArrayPubkeyArrayV2 = Array.from(binArrayPubkeySetV2);

  const lbPairAndBinArrays = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
    dlmm.pubkey,
    SYSVAR_CLOCK_ADDRESS,
    ...binArrayPubkeyArrayV2,
  ]);

  const [lbPairAccInfo, clockAccInfo, ...binArraysAccInfo] = lbPairAndBinArrays;

  const positionBinArraysMapV2 = new Map();
  for (let i = 0; i < binArraysAccInfo.length; i++) {
    const binArrayPubkey = binArrayPubkeyArrayV2[i];
    const binArrayAccBufferV2 = binArraysAccInfo[i];
    if (binArrayAccBufferV2.exists) {
      const binArrayAccInfo = decodeBinArray(binArrayAccBufferV2).data;
      positionBinArraysMapV2.set(binArrayPubkey, binArrayAccInfo);
    }
  }

  if (!lbPairAccInfo.exists)
    throw new Error(`LB Pair account ${dlmm.pubkey} not found`);

  const lbPair = decodeLbPair(lbPairAccInfo).data;

  const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

  const userPositions = await Promise.all(
    positions.map(async (position) => {
      return {
        publicKey: position.address(),
        positionData: await processPosition(
          dlmm.programAddress,
          lbPair,
          clock,
          position,
          dlmm.tokenX.mint,
          dlmm.tokenY.mint,
          dlmm.rewards[0]?.mint,
          dlmm.rewards[1]?.mint,
          positionBinArraysMapV2,
        ),
        version: position.version(),
      };
    }),
  );

  return {
    activeBin,
    userPositions,
  };
}

export async function quoteExtendPosition(
  dlmm: DLMM,
  currentMinBinId: number,
  currentMaxBinId: number,
  binCountToExpand: number,
) {
  const positionExtendCost = await getPositionExpandRentExemption(
    currentMinBinId,
    currentMaxBinId,
    dlmm.rpc,
    binCountToExpand,
  );

  const lowerBinArrayIndex = binIdToBinArrayIndex(currentMinBinId);
  const upperBinArrayIndex = binIdToBinArrayIndex(
    currentMaxBinId + binCountToExpand,
  );

  const binArraysCount = (
    await binArraysToBeCreate(dlmm, lowerBinArrayIndex, upperBinArrayIndex)
  ).length;

  const binArrayCost = new Decimal(binArraysCount).mul(
    new Decimal(BIN_ARRAY_FEE),
  );

  return {
    positionExtendCost: new Decimal(positionExtendCost.toString()).div(
      new Decimal(LAMPORTS_PER_SOL),
    ),
    binArrayCost,
  };
}

export async function quoteCreatePosition(
  dlmm: DLMM,
  { strategy }: TQuoteCreatePositionParams,
) {
  const { minBinId, maxBinId } = strategy;

  const binCount = maxBinId - minBinId + 1;
  let positionCount = Math.floor(binCount / Number(MAX_BINS_PER_POSITION));
  if (binCount % Number(MAX_BINS_PER_POSITION) > 0) {
    positionCount++;
  }

  let positionReallocCost = 0;

  let nextLowerBinId = minBinId;
  for (let i = 0; i < positionCount; i++) {
    const lowerBinId = nextLowerBinId;
    const upperBinId = Math.min(
      maxBinId,
      lowerBinId + Number(DEFAULT_BIN_PER_POSITION) - 1,
    );

    const maxUpperBinId = Math.min(
      maxBinId,
      lowerBinId + Number(MAX_BINS_PER_POSITION) - 1,
    );

    const binToExpand = maxUpperBinId - upperBinId;
    const { positionExtendCost } = await dlmm.quoteExtendPosition(
      lowerBinId,
      upperBinId,
      binToExpand,
    );

    positionReallocCost += positionExtendCost.toNumber();
    nextLowerBinId = maxUpperBinId + 1;
  }

  const lowerBinArrayIndex = binIdToBinArrayIndex(minBinId);
  const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);
  const upperBinArrayIndex =
    maxBinArrayIndex > lowerBinArrayIndex + 1n
      ? maxBinArrayIndex
      : lowerBinArrayIndex + 1n;

  let bitmapExtensionCost = 0;
  if (
    isOverflowDefaultBinArrayBitmap(lowerBinArrayIndex) ||
    isOverflowDefaultBinArrayBitmap(upperBinArrayIndex)
  ) {
    bitmapExtensionCost = BIN_ARRAY_BITMAP_FEE;
  }

  const binArraysCount = (
    await binArraysToBeCreate(dlmm, lowerBinArrayIndex, upperBinArrayIndex)
  ).length;

  const transactionCount = Math.ceil(
    (maxBinId - minBinId + 1) / Number(DEFAULT_BIN_PER_POSITION),
  );

  const binArrayCost = binArraysCount * BIN_ARRAY_FEE;

  return {
    positionCount,
    positionCost: positionCount * POSITION_FEE,
    positionReallocCost,
    bitmapExtensionCost,
    binArraysCount,
    binArrayCost,
    transactionCount,
  };
}

export async function createEmptyPosition(
  dlmm: DLMM,
  { positionPubKey, minBinId, maxBinId, user }: CreateEmptyPositionParams,
) {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const createPositionIx = getInitializePositionInstruction(
    {
      payer: user,
      position: positionPubKey,
      lbPair: dlmm.pubkey,
      owner: user,
      rent: SYSVAR_RENT_ADDRESS,
      eventAuthority,
      program: dlmm.programAddress,
      lowerBinId: minBinId,
      width: maxBinId - minBinId + 1,
    },
    { programAddress: dlmm.programAddress },
  );

  const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);

  const createBinArrayIxs = await createBinArraysIfNeeded(
    dlmm,
    binArrayIndexes,
    user,
  );

  const instructions = [createPositionIx, ...createBinArrayIxs];

  return { instructions };
}

export async function getPosition(
  dlmm: DLMM,
  positionPubKey: Address,
): Promise<LbPosition> {
  const positionAccountInfo = await fetchEncodedAccount(
    dlmm.rpc,
    positionPubKey,
  );

  if (!positionAccountInfo.exists) {
    throw new Error(`Position account ${positionPubKey} not found`);
  }

  let position: IPosition = wrapPosition(positionPubKey, positionAccountInfo);

  const binArrayKeys = await position.getBinArrayKeysCoverage(
    dlmm.programAddress,
  );

  const [lbPairAccInfo, clockAccInfo, ...binArrayAccountsInfo] =
    await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      dlmm.pubkey,
      SYSVAR_CLOCK_ADDRESS,
      ...binArrayKeys,
    ]);

  const lbPair = decodeLbPair(existingAccount(lbPairAccInfo)).data;
  const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

  const binArrayMap = new Map<String, BinArray>();

  for (let i = 0; i < binArrayAccountsInfo.length; i++) {
    const binArrayAccountInfo = binArrayAccountsInfo[i];
    if (binArrayAccountInfo.exists) {
      const binArrayState = decodeBinArray(binArrayAccountInfo).data;

      binArrayMap.set(binArrayKeys[i], binArrayState);
    }
  }

  return {
    publicKey: positionPubKey,
    positionData: await processPosition(
      dlmm.programAddress,
      lbPair,
      clock,
      position,
      dlmm.tokenX.mint,
      dlmm.tokenY.mint,
      dlmm.rewards[0]?.mint,
      dlmm.rewards[1]?.mint,
      binArrayMap,
    ),
    version: position.version(),
  };
}

export async function closePositionIfEmpty(
  dlmm: DLMM,
  { owner, position }: ClosePositionIfEmptyParams,
): Promise<{ instructions: Instruction[] }> {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const closePositionIfEmptyIx = getClosePositionIfEmptyInstruction(
    {
      rentReceiver: owner.address,
      position: position.publicKey,
      sender: owner,
      eventAuthority,
      program: dlmm.programAddress,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [closePositionIfEmptyIx] };
}

export async function closePosition(
  dlmm: DLMM,
  { owner, position }: ClosePositionParams,
): Promise<{ instructions: Instruction[] }> {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const closePositionIx = getClosePosition2Instruction(
    {
      rentReceiver: owner.address,
      position: position.publicKey,
      sender: owner,
      eventAuthority,
      program: dlmm.programAddress,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [closePositionIx] };
}

export async function initializePositionByOperator(
  dlmm: DLMM,
  {
    lowerBinId,
    positionWidth,
    owner,
    feeOwner,
    base,
    operator,
    payer,
    lockReleasePoint,
  }: InitializePositionByOperatorParams,
): Promise<{ instructions: Instruction[] }> {
  const [positionPda, _bump] = await derivePosition(
    dlmm.pubkey,
    base.address,
    lowerBinId,
    positionWidth,
    dlmm.programAddress,
  );

  const [operatorTokenX] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenXMint,
    owner: operator.address,
    tokenProgram: dlmm.tokenX.owner,
  });

  const [ownerTokenX] = await findAssociatedTokenPda({
    mint: dlmm.lbPair.tokenXMint,
    owner,
    tokenProgram: dlmm.tokenX.owner,
  });

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const initializePositionByOperatorIx =
    getInitializePositionByOperatorInstruction(
      {
        lbPair: dlmm.pubkey,
        position: positionPda,
        base,
        operator,
        owner,
        ownerTokenX,
        operatorTokenX,
        payer,
        eventAuthority,
        program: dlmm.programAddress,
        lowerBinId,
        width: positionWidth,
        feeOwner,
        lockReleasePoint,
      },
      { programAddress: dlmm.programAddress },
    );

  return { instructions: [initializePositionByOperatorIx] };
}

export async function decreasePositionLength(
  dlmm: DLMM,
  position: Address,
  side: ResizeSide,
  length: number,
  owner: TransactionSigner,
  allowParallelExecution = true,
) {
  const positionAccount = await fetchEncodedAccount(dlmm.rpc, position);
  assertAccountExists(positionAccount);

  const positionState = wrapPosition(position, positionAccount);

  const newWidth = positionState.width() - length;

  // 1. Cap if it exceeds the min position length
  if (newWidth <= 0) {
    // Position must have at least one bin
    length = length - Math.abs(newWidth) - 1;
  }

  const groupedIxs: Instruction[][] = [];

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  // 2. Split into multiple decrease position length ix to bypass stack size limit
  for (let i = length; i > 0; i -= Number(MAX_RESIZE_LENGTH)) {
    const lengthToReduce = Math.min(i, Number(MAX_RESIZE_LENGTH));

    const decreasePositionLengthIx = getDecreasePositionLengthInstruction(
      {
        position,
        owner,
        rentReceiver: positionState.owner(),
        eventAuthority,
        program: dlmm.programAddress,
        lengthToRemove: lengthToReduce,
        side: Number(side),
      },
      { programAddress: dlmm.programAddress },
    );

    groupedIxs.push([
      allowParallelExecution
        ? {
            // Trick to make each decrease position length transaction to be unique to allow parallel execution
            ...decreasePositionLengthIx,
            accounts: [
              ...decreasePositionLengthIx.accounts,
              {
                address: getAddressDecoder().decode(
                  crypto.getRandomValues(new Uint8Array(32)),
                ),
                role: AccountRole.READONLY,
              },
            ],
          }
        : decreasePositionLengthIx,
    ]);
  }

  return groupedIxs.map((ixs) => {
    return { instructions: ixs };
  });
}

export async function increasePositionLength(
  dlmm: DLMM,
  position: Address,
  side: ResizeSide,
  length: number,
  funder: TransactionSigner,
  owner: TransactionSigner,
  allowParallelExecution = true,
) {
  const positionAccount = await fetchEncodedAccount(dlmm.rpc, position);
  assertAccountExists(positionAccount);

  const positionState = wrapPosition(position, positionAccount);

  const newWidth = positionState.width() + length;

  // 1. Cap if it exceeds the max position length
  if (newWidth > Number(POSITION_MAX_LENGTH)) {
    length = Number(POSITION_MAX_LENGTH) - positionState.width();
  }

  const groupedIxs = await increasePositionLengthIxs(
    dlmm,
    position,
    side,
    length,
    funder,
    owner,
    allowParallelExecution,
  );

  return groupedIxs.map((ixs) => {
    return { instructions: ixs };
  });
}

export async function createExtendedEmptyPosition(
  dlmm: DLMM,
  lowerBinid: number,
  upperBinId: number,
  position: TransactionSigner,
  owner: TransactionSigner,
) {
  const positionWidth = upperBinId - lowerBinid + 1;
  const basePositionWidth = Math.min(
    positionWidth,
    Number(DEFAULT_BIN_PER_POSITION),
  );

  const ixs = await createInitAndExtendPositionIx(
    dlmm,
    lowerBinid,
    upperBinId,
    basePositionWidth,
    owner,
    position,
  );

  return { instructions: ixs };
}

export async function enablePositionPermissionlessClaimFee(
  dlmm: DLMM,
  { position, owner }: EnablePositionPermissionlessClaimFeeParams,
) {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const enablePositionPermissionlessClaimFeeIx =
    getSetPermissionlessOperationBitsInstruction(
      {
        position,
        owner,
        eventAuthority,
        program: dlmm.programAddress,
        bits: encodePositionPermissions([PositionPermission.ClaimFee]),
      },
      { programAddress: dlmm.programAddress },
    );

  return { instructions: [enablePositionPermissionlessClaimFeeIx] };
}

export async function createInitAndExtendPositionIx(
  dlmm: DLMM,
  lowerBinId: number,
  upperBinId: number,
  basePositionWidth: number,
  user: TransactionSigner,
  position: TransactionSigner,
) {
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const createPositionIx = getInitializePositionInstruction(
    {
      payer: user,
      position,
      lbPair: dlmm.pubkey,
      owner: user,
      eventAuthority,
      program: dlmm.programAddress,
      lowerBinId,
      width: basePositionWidth,
    },
    { programAddress: dlmm.programAddress },
  );

  const extendedBinCount = getExtendedPositionBinCount(lowerBinId, upperBinId);

  if (extendedBinCount > 0) {
    const extendPositionIxs = await increasePositionLengthIxs(
      dlmm,
      position.address,
      ResizeSide.Upper,
      extendedBinCount,
      user,
      user,
      false,
    );

    return [createPositionIx, ...extendPositionIxs.flat()];
  } else {
    return [createPositionIx];
  }
}

export async function increasePositionLengthIxs(
  dlmm: DLMM,
  position: Address,
  side: ResizeSide,
  length: number,
  funder: TransactionSigner,
  positionOwner: TransactionSigner,
  allowParallelExecution = true,
) {
  // Split into multiple increase position length ix to bypass stack size limit
  const groupedIxs: Instruction[][] = [];

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  for (let i = 0; i < length; i += Number(MAX_RESIZE_LENGTH)) {
    const lengthToAdd = Math.min(length - i, Number(MAX_RESIZE_LENGTH));

    const increasePositionLengthIx = getIncreasePositionLengthInstruction(
      {
        lbPair: dlmm.pubkey,
        position,
        owner: positionOwner,
        funder,
        eventAuthority,
        program: dlmm.programAddress,
        lengthToAdd,
        side: Number(side),
      },
      { programAddress: dlmm.programAddress },
    );

    groupedIxs.push([
      allowParallelExecution
        ? {
            // Trick to make each increase position length transaction to be unique to allow parallel execution
            ...increasePositionLengthIx,
            accounts: [
              ...increasePositionLengthIx.accounts,
              {
                address: getAddressDecoder().decode(
                  crypto.getRandomValues(new Uint8Array(32)),
                ),
                role: AccountRole.READONLY,
              },
            ],
          }
        : increasePositionLengthIx,
    ]);
  }

  return groupedIxs;
}

export async function processPosition(
  programAddress: Address,
  lbPair: LbPair,
  clock: Clock,
  position: IPosition,
  baseMint: Account<Mint>,
  quoteMint: Account<Mint>,
  rewardMint0: Account<Mint> | null,
  rewardMint1: Account<Mint> | null,
  binArrayMap: Map<String, BinArray>,
): Promise<PositionData | null> {
  const lbPairKey = position.lbPair();
  const lowerBinId = position.lowerBinId();
  const upperBinId = position.upperBinId();

  const posShares = position.liquidityShares();
  const lastUpdatedAt = position.lastUpdatedAt();
  const feeInfos = position.feeInfos();

  const totalClaimedFeeXAmount = position.totalClaimedFeeXAmount();
  const totalClaimedFeeYAmount = position.totalClaimedFeeYAmount();

  const positionRewardInfos = position.rewardInfos();

  const feeOwner = position.feeOwner();

  const tokenScale = TokenScale.fromMints(
    baseMint,
    quoteMint,
    Number(clock.unixTimestamp),
  );

  const bins = await getBinsInRange(
    lbPairKey,
    lbPair,
    lowerBinId,
    upperBinId,
    baseMint.data.decimals,
    quoteMint.data.decimals,
    binArrayMap,
    programAddress,
    tokenScale,
  );

  if (!bins.length) return null;

  const positionData: PositionBinData[] = [];

  let totalXAmount = new Decimal(0);
  let totalYAmount = new Decimal(0);

  const ZERO = 0n;

  let feeX = ZERO;
  let feeY = ZERO;

  let rewards = [ZERO, ZERO];

  bins.forEach((bin, idx) => {
    const binSupply = bin.supply;
    const posShare = posShares[idx];

    const posBinRewardInfo = positionRewardInfos[idx];

    const positionXAmount =
      binSupply === ZERO ? ZERO : (posShare * bin.xAmount) / binSupply;

    const positionYAmount =
      binSupply === ZERO ? ZERO : (posShare * bin.yAmount) / binSupply;

    totalXAmount = totalXAmount.add(new Decimal(positionXAmount.toString()));
    totalYAmount = totalYAmount.add(new Decimal(positionYAmount.toString()));

    const feeInfo = feeInfos[idx];

    const newFeeX =
      posShare === 0n
        ? 0n
        : mulShr(
            posShares[idx] >> BigInt(SCALE_OFFSET),
            wrappingSubU128(
              bin.feeAmountXPerTokenStored,
              feeInfo.feeXPerTokenComplete,
            ),
            SCALE_OFFSET,
            Rounding.Down,
          );

    const newFeeY =
      posShare === 0n
        ? 0n
        : mulShr(
            posShares[idx] >> BigInt(SCALE_OFFSET),
            wrappingSubU128(
              bin.feeAmountYPerTokenStored,
              feeInfo.feeYPerTokenComplete,
            ),
            SCALE_OFFSET,
            Rounding.Down,
          );

    const claimableFeeX = newFeeX + feeInfo.feeXPending;
    const claimableFeeY = newFeeY + feeInfo.feeYPending;

    feeX = feeX + claimableFeeX;
    feeY = feeY + claimableFeeY;

    const claimableRewardsInBin = [0n, 0n];

    if (!isSupportLimitOrder(lbPair)) {
      for (let j = 0; j < claimableRewardsInBin.length; j++) {
        const pairRewardInfo = lbPair.rewardInfos[j];

        if (pairRewardInfo.mint !== DEFAULT_ADDRESS) {
          let rewardPerTokenStored = bin.rewardPerTokenStored[j];

          if (
            bin.binId == lbPair.activeId &&
            bin.supply >> BigInt(SCALE_OFFSET) > 0n
          ) {
            const currentTime = BigInt(
              Math.min(
                Number(clock.unixTimestamp),
                Number(pairRewardInfo.rewardDurationEnd),
              ),
            );

            const delta = currentTime - pairRewardInfo.lastUpdateTime;
            const liquiditySupply = bin.supply >> BigInt(SCALE_OFFSET);

            const rewardPerTokenStoredDelta =
              (pairRewardInfo.rewardRate * delta) / liquiditySupply;

            rewardPerTokenStored =
              rewardPerTokenStored + rewardPerTokenStoredDelta;
          }

          const delta = wrappingSubU128(
            rewardPerTokenStored,
            posBinRewardInfo.rewardPerTokenCompletes[j],
          );

          const newReward =
            posShares[idx] === 0n
              ? 0n
              : mulShr(
                  delta,
                  posShares[idx] >> BigInt(SCALE_OFFSET),
                  SCALE_OFFSET,
                  Rounding.Down,
                );

          const claimableReward =
            newReward + posBinRewardInfo.rewardPendings[j];

          claimableRewardsInBin[j] = claimableRewardsInBin[j] + claimableReward;
          rewards[j] = rewards[j] + claimableReward;
        }
      }
    }

    positionData.push({
      binId: bin.binId,
      price: bin.price,
      pricePerToken: bin.pricePerToken,
      binXAmount: bin.xAmount.toString(),
      binYAmount: bin.yAmount.toString(),
      binLiquidity: binSupply.toString(),
      positionLiquidity: posShare.toString(),
      positionXAmount: positionXAmount.toString(),
      positionYAmount: positionYAmount.toString(),
      positionFeeXAmount: claimableFeeX.toString(),
      positionFeeYAmount: claimableFeeY.toString(),
      positionRewardAmount: claimableRewardsInBin.map((amount) =>
        amount.toString(),
      ),
      pricePerTokenScaled: bin.pricePerTokenScaled,
      positionXAmountScaled: tokenScale
        .scaleAmount(positionXAmount, true)
        .toString(),
      positionYAmountScaled: tokenScale
        .scaleAmount(positionYAmount, false)
        .toString(),
      positionFeeXAmountScaled: tokenScale
        .scaleAmount(claimableFeeX, true)
        .toString(),
      positionFeeYAmountScaled: tokenScale
        .scaleAmount(claimableFeeY, false)
        .toString(),
    });
  });

  const currentEpoch = clock.epoch;

  const feeXExcludeTransferFee = calculateTransferFeeExcludedAmount(
    feeX,
    baseMint,
    currentEpoch,
  ).amount;

  const feeYExcludeTransferFee = calculateTransferFeeExcludedAmount(
    feeY,
    quoteMint,
    currentEpoch,
  ).amount;

  const rewardOne = rewards[0];
  const rewardTwo = rewards[1];

  let rewardOneExcludeTransferFee = 0n;
  let rewardTwoExcludeTransferFee = 0n;

  if (rewardMint0) {
    rewardOneExcludeTransferFee = calculateTransferFeeExcludedAmount(
      rewardOne,
      rewardMint0,
      currentEpoch,
    ).amount;
  }

  if (rewardMint1) {
    rewardTwoExcludeTransferFee = calculateTransferFeeExcludedAmount(
      rewardTwo,
      rewardMint1,
      currentEpoch,
    ).amount;
  }

  const totalXAmountExcludeTransferFee = calculateTransferFeeExcludedAmount(
    BigInt(totalXAmount.floor().toFixed()),
    baseMint,
    currentEpoch,
  ).amount;

  const totalYAmountExcludeTransferFee = calculateTransferFeeExcludedAmount(
    BigInt(totalYAmount.floor().toFixed()),
    quoteMint,
    currentEpoch,
  ).amount;

  return {
    totalXAmount: totalXAmount.toString(),
    totalYAmount: totalYAmount.toString(),
    totalXAmountScaled: tokenScale.scaleAmount(totalXAmount, true).toString(),
    totalYAmountScaled: tokenScale.scaleAmount(totalYAmount, false).toString(),
    positionBinData: positionData,
    lastUpdatedAt,
    lowerBinId,
    upperBinId,
    feeX,
    feeY,
    // `feeXScaled` and `feeYScaled` are bigint, so the fraction is discarded.
    feeXScaled: BigInt(tokenScale.scaleAmount(feeX, true).floor().toFixed(0)),
    feeYScaled: BigInt(tokenScale.scaleAmount(feeY, false).floor().toFixed(0)),
    rewardOne,
    rewardTwo,
    feeOwner,
    totalClaimedFeeXAmount,
    totalClaimedFeeYAmount,
    totalXAmountExcludeTransferFee,
    totalYAmountExcludeTransferFee,
    rewardOneExcludeTransferFee,
    rewardTwoExcludeTransferFee,
    feeXExcludeTransferFee,
    feeYExcludeTransferFee,
    owner: position.owner(),
  };
}
