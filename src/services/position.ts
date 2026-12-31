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
  assertAccountExists,
  fetchEncodedAccount,
  getAddressDecoder,
  Instruction,
  type MaybeEncodedAccount,
  TransactionSigner,
} from "@solana/kit";
import {
  DEFAULT_ADDRESS,
  DEFAULT_BIN_PER_POSITION,
  LAMPORTS_PER_SOL,
  MAX_BINS_PER_POSITION,
  MAX_RESIZE_LENGTH,
  POSITION_MAX_LENGTH,
  SCALE_OFFSET,
} from "../constants";
import type { DLMM } from "../dlmm";
import {
  decodeBinArray,
  decodeLbPair,
  getBinArrayBitmapExtensionSize,
  getBinArraySize,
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
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { derivePosition } from "../helpers/derive";
import { getTokenProgramId, isSupportLimitOrder } from "../helpers/lbPair";
import {
  calculatePositionSize,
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
  chunks,
  encodePositionPermissions,
  getProgramAddress,
  Opt,
} from "../helpers/utils";
import { mulShr, Rounding, wrappingSubU128 } from "../math/utils";
import { SYSVAR_CLOCK_ADDRESS } from "../sysvars";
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
  ResizeSide,
  TokenReserve,
  TQuoteCreatePositionParams,
} from "../types";
import {
  binArraysToBeCreate,
  createBinArraysIfNeeded,
  getBinsInRange,
} from "./bins";
import {
  existingAccount,
  getEventAccounts,
  getRentExemptions,
  withRemainingAccounts,
} from "./common";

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

/** Fetches the bin arrays the positions cover, in the same requests as `otherKeys`. */
export async function fetchPositionAccounts(
  rpc: DlmmRpc,
  programAddress: Address,
  positions: IPosition[],
  otherKeys: Address[],
) {
  const binArrayKeys = [
    ...new Set(
      (
        await Promise.all(
          positions.map((position) =>
            position.getBinArrayKeysCoverage(programAddress),
          ),
        )
      ).flat(),
    ),
  ];
  const accounts = await chunkedGetMultipleAccountInfos(rpc, [
    ...otherKeys,
    ...binArrayKeys,
  ]);

  const binArrayMap = new Map<string, BinArray>();
  accounts.slice(otherKeys.length).forEach((account, i) => {
    if (account.exists) {
      binArrayMap.set(binArrayKeys[i], decodeBinArray(account).data);
    }
  });

  return { otherAccounts: accounts.slice(0, otherKeys.length), binArrayMap };
}

/** A position of the pair of `dlmm`, with its amounts, fees and rewards. */
export async function toLbPosition(
  dlmm: DLMM,
  lbPair: LbPair,
  clock: Clock,
  position: IPosition,
  binArrayMap: Map<string, BinArray>,
): Promise<LbPosition> {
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
      binArrayMap,
    ),
    version: position.version(),
  };
}

/** Decodes the reserves, mints and reward mints of a pair, in that order. */
function decodePairTokens(
  lbPairKey: Address,
  lbPair: LbPair,
  accounts: MaybeEncodedAccount[],
) {
  const [reserveX, reserveY, mintX, mintY, ...rewardMints] = accounts;
  if (!reserveX.exists || !reserveY.exists)
    throw new Error(`Reserve account for LB Pair ${lbPairKey} not found`);
  const reserveXAmount = decodeToken(reserveX).data.amount;
  const reserveYAmount = decodeToken(reserveY).data.amount;

  if (!mintX.exists || !mintY.exists)
    throw new Error(`Mint account for LB Pair ${lbPairKey} not found`);
  const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPair);

  // These reserves only serve to process positions, so they need no transfer hook accounts
  const tokenX: TokenReserve = {
    publicKey: lbPair.tokenXMint,
    reserve: lbPair.reserveX,
    amount: reserveXAmount,
    mint: decodeMint(mintX),
    owner: tokenXProgram,
    transferHookAccountMetas: [],
  };
  const tokenY: TokenReserve = {
    publicKey: lbPair.tokenYMint,
    reserve: lbPair.reserveY,
    amount: reserveYAmount,
    mint: decodeMint(mintY),
    owner: tokenYProgram,
    transferHookAccountMetas: [],
  };

  const [rewardMint0, rewardMint1] = rewardMints.map((account, i) =>
    lbPair.rewardInfos[i].mint === DEFAULT_ADDRESS
      ? null
      : decodeMint(existingAccount(account)),
  );

  return { tokenX, tokenY, rewardMint0, rewardMint1 };
}

export async function getAllLbPairPositionsByUser(
  rpc: DlmmRpc,
  userPubKey: Address,
  opt?: Opt,
  getPositionsOpt?: GetPositionsOpt,
): Promise<Map<string, PositionInfo>> {
  const programAddress = getProgramAddress(opt);

  const positionAccounts = await chunkedGetProgramAccounts(
    rpc,
    programAddress,
    [positionV2Filter(), positionOwnerFilter(userPubKey)],
    getPositionsOpt?.chunkSize,
    getPositionsOpt?.onChunkFetched,
    getPositionsOpt?.isParallelExecution,
  );
  const positions = positionAccounts.map((p) =>
    wrapPosition(p.pubkey, p.account),
  );
  const lbPairKeys = [...new Set(positions.map((p) => p.lbPair()))];

  const {
    otherAccounts: [clockAccount, ...lbPairAccounts],
    binArrayMap,
  } = await fetchPositionAccounts(rpc, programAddress, positions, [
    SYSVAR_CLOCK_ADDRESS,
    ...lbPairKeys,
  ]);

  const lbPairs = lbPairAccounts.map((account, i) => {
    if (!account.exists)
      throw new Error(`LB Pair account ${lbPairKeys[i]} not found`);
    return decodeLbPair(account).data;
  });

  const tokenAccounts = await chunkedGetMultipleAccountInfos(
    rpc,
    lbPairs.flatMap(
      ({ reserveX, reserveY, tokenXMint, tokenYMint, rewardInfos }) => [
        reserveX,
        reserveY,
        tokenXMint,
        tokenYMint,
        rewardInfos[0].mint,
        rewardInfos[1].mint,
      ],
    ),
  );
  const tokens = chunks(tokenAccounts, 6).map((accounts, i) =>
    decodePairTokens(lbPairKeys[i], lbPairs[i], accounts),
  );

  const clock: Clock = ClockLayout.decode(existingAccount(clockAccount).data);

  const positionsMap = new Map<string, PositionInfo>();

  for (const [i, lbPairKey] of lbPairKeys.entries()) {
    const lbPair = lbPairs[i];
    const { tokenX, tokenY, rewardMint0, rewardMint1 } = tokens[i];

    const lbPairPositionsData = await Promise.all(
      positions
        .filter((position) => position.lbPair() === lbPairKey)
        .map(async (position) => ({
          publicKey: position.address(),
          positionData: await processPosition(
            programAddress,
            lbPair,
            clock,
            position,
            tokenX.mint,
            tokenY.mint,
            rewardMint0,
            rewardMint1,
            binArrayMap,
          ),
          version: position.version(),
        })),
    );

    positionsMap.set(lbPairKey, {
      publicKey: lbPairKey,
      lbPair,
      tokenX,
      tokenY,
      lbPairPositionsData,
    });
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

  const filteredPositions = new Map<string, PositionInfo>();

  for (const [lbPairKey, positionInfo] of allPositions) {
    const { tokenXMint, tokenYMint } = positionInfo.lbPair;

    if (tokenXMint === tokenMint || tokenYMint === tokenMint) {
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
  const [activeBin, positionAccounts] = await Promise.all([
    dlmm.getActiveBin(),
    userPubKey
      ? chunkedGetProgramAccounts(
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
        )
      : undefined,
  ]);

  if (!activeBin) {
    throw new Error("Error fetching active bin");
  }

  if (!positionAccounts) {
    return { activeBin, userPositions: [] };
  }

  const positions = positionAccounts.map((p) =>
    wrapPosition(p.pubkey, p.account),
  );
  const {
    otherAccounts: [lbPairAccount, clockAccount],
    binArrayMap,
  } = await fetchPositionAccounts(dlmm.rpc, dlmm.programAddress, positions, [
    dlmm.pubkey,
    SYSVAR_CLOCK_ADDRESS,
  ]);

  if (!lbPairAccount.exists)
    throw new Error(`LB Pair account ${dlmm.pubkey} not found`);

  const lbPair = decodeLbPair(lbPairAccount).data;
  const clock: Clock = ClockLayout.decode(existingAccount(clockAccount).data);

  const userPositions = await Promise.all(
    positions.map((position) =>
      toLbPosition(dlmm, lbPair, clock, position, binArrayMap),
    ),
  );

  return { activeBin, userPositions };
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

  const [binArrayRent] = await getRentExemptions(dlmm.rpc, [getBinArraySize()]);
  const binArrayCost = new Decimal(binArraysCount)
    .mul(new Decimal(binArrayRent.toString()))
    .div(new Decimal(LAMPORTS_PER_SOL));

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

  const positionSizes = Array.from({ length: positionCount }, (_, i) =>
    calculatePositionSize(
      Math.min(
        binCount - i * Number(MAX_BINS_PER_POSITION),
        Number(MAX_BINS_PER_POSITION),
      ),
    ),
  );

  const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);
  const [bitmapExtension] = await deriveBinArrayBitmapExtension(
    dlmm.pubkey,
    dlmm.programAddress,
  );
  const needsBitmapExtension =
    binArrayIndexes.some(isOverflowDefaultBinArrayBitmap) &&
    !(await chunkedGetMultipleAccountInfos(dlmm.rpc, [bitmapExtension]))[0]
      .exists;

  const sizes = [
    ...new Set([
      calculatePositionSize(Number(DEFAULT_BIN_PER_POSITION)),
      ...positionSizes,
      getBinArraySize(),
      getBinArrayBitmapExtensionSize(),
    ]),
  ];
  const lamports = await getRentExemptions(dlmm.rpc, sizes);
  const rent = (size: number) => Number(lamports[sizes.indexOf(size)]);

  const baseRent = rent(
    calculatePositionSize(Number(DEFAULT_BIN_PER_POSITION)),
  );
  const positionReallocLamports = positionSizes.reduce(
    (total, size) => total + rent(size) - baseRent,
    0,
  );

  const binArraysCount = (
    await binArraysToBeCreate(
      dlmm,
      binArrayIndexes[0],
      binArrayIndexes[binArrayIndexes.length - 1],
    )
  ).length;

  const transactionCount = Math.ceil(
    (maxBinId - minBinId + 1) / Number(DEFAULT_BIN_PER_POSITION),
  );

  return {
    positionCount,
    positionCost: (positionCount * baseRent) / LAMPORTS_PER_SOL,
    positionReallocCost: positionReallocLamports / LAMPORTS_PER_SOL,
    bitmapExtensionCost: needsBitmapExtension
      ? rent(getBinArrayBitmapExtensionSize()) / LAMPORTS_PER_SOL
      : 0,
    binArraysCount,
    binArrayCost: (binArraysCount * rent(getBinArraySize())) / LAMPORTS_PER_SOL,
    transactionCount,
  };
}

async function getInitializePositionIx(
  dlmm: DLMM,
  position: TransactionSigner,
  user: TransactionSigner,
  lowerBinId: number,
  width: number,
) {
  return getInitializePositionInstruction(
    {
      payer: user,
      position,
      lbPair: dlmm.pubkey,
      owner: user,
      ...(await getEventAccounts(dlmm)),
      lowerBinId,
      width,
    },
    { programAddress: dlmm.programAddress },
  );
}

export async function createEmptyPosition(
  dlmm: DLMM,
  { positionPubKey, minBinId, maxBinId, user }: CreateEmptyPositionParams,
) {
  const createPositionIx = await getInitializePositionIx(
    dlmm,
    positionPubKey,
    user,
    minBinId,
    maxBinId - minBinId + 1,
  );
  const createBinArrayIxs = await createBinArraysIfNeeded(
    dlmm,
    getBinArrayIndexesCoverage(minBinId, maxBinId),
    user,
  );

  return { instructions: [createPositionIx, ...createBinArrayIxs] };
}

export async function getPosition(
  dlmm: DLMM,
  positionPubKey: Address,
): Promise<LbPosition> {
  const positionAccount = await fetchEncodedAccount(dlmm.rpc, positionPubKey);
  if (!positionAccount.exists) {
    throw new Error(`Position account ${positionPubKey} not found`);
  }

  const position = wrapPosition(positionPubKey, positionAccount);
  const {
    otherAccounts: [lbPairAccount, clockAccount],
    binArrayMap,
  } = await fetchPositionAccounts(
    dlmm.rpc,
    dlmm.programAddress,
    [position],
    [dlmm.pubkey, SYSVAR_CLOCK_ADDRESS],
  );

  const lbPair = decodeLbPair(existingAccount(lbPairAccount)).data;
  const clock: Clock = ClockLayout.decode(existingAccount(clockAccount).data);

  return toLbPosition(dlmm, lbPair, clock, position, binArrayMap);
}

/** The accounts shared by both ways of closing a position. */
async function getClosePositionAccounts(
  dlmm: DLMM,
  { owner, position }: ClosePositionParams,
) {
  return {
    rentReceiver: position.positionData.owner,
    position: position.publicKey,
    sender: owner,
    ...(await getEventAccounts(dlmm)),
  };
}

export async function closePositionIfEmpty(
  dlmm: DLMM,
  params: ClosePositionIfEmptyParams,
): Promise<{ instructions: Instruction[] }> {
  const closePositionIfEmptyIx = getClosePositionIfEmptyInstruction(
    await getClosePositionAccounts(dlmm, params),
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [closePositionIfEmptyIx] };
}

export async function closePosition(
  dlmm: DLMM,
  params: ClosePositionParams,
): Promise<{ instructions: Instruction[] }> {
  const closePositionIx = getClosePosition2Instruction(
    await getClosePositionAccounts(dlmm, params),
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
  const [positionPda] = await derivePosition(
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

  const eventAccounts = await getEventAccounts(dlmm);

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
        ...eventAccounts,
        lowerBinId,
        width: positionWidth,
        feeOwner,
        lockReleasePoint,
      },
      { programAddress: dlmm.programAddress },
    );

  return { instructions: [initializePositionByOperatorIx] };
}

async function fetchPositionToResize(dlmm: DLMM, position: Address) {
  const account = await fetchEncodedAccount(dlmm.rpc, position);
  assertAccountExists(account);
  return wrapPosition(position, account);
}

/** Adds a random account, so that equal resize transactions differ and can be sent in parallel. */
function withUniqueAccount(instruction: Instruction): Instruction {
  return withRemainingAccounts(instruction, [
    {
      address: getAddressDecoder().decode(
        crypto.getRandomValues(new Uint8Array(32)),
      ),
      role: AccountRole.READONLY,
    },
  ]);
}

export async function decreasePositionLength(
  dlmm: DLMM,
  position: Address,
  side: ResizeSide,
  length: number,
  owner: TransactionSigner,
  allowParallelExecution = true,
) {
  const positionState = await fetchPositionToResize(dlmm, position);

  // A position keeps at least one bin
  const newWidth = positionState.width() - length;
  if (newWidth <= 0) {
    length = length - Math.abs(newWidth) - 1;
  }

  const eventAccounts = await getEventAccounts(dlmm);
  const transactions: { instructions: Instruction[] }[] = [];

  // One instruction resizes at most MAX_RESIZE_LENGTH bins, to stay within the stack size limit
  for (let i = length; i > 0; i -= Number(MAX_RESIZE_LENGTH)) {
    const instruction = getDecreasePositionLengthInstruction(
      {
        position,
        owner,
        rentReceiver: positionState.owner(),
        ...eventAccounts,
        lengthToRemove: Math.min(i, Number(MAX_RESIZE_LENGTH)),
        side: Number(side),
      },
      { programAddress: dlmm.programAddress },
    );

    transactions.push({
      instructions: [
        allowParallelExecution ? withUniqueAccount(instruction) : instruction,
      ],
    });
  }

  return transactions;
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
  const positionState = await fetchPositionToResize(dlmm, position);

  if (positionState.width() + length > Number(POSITION_MAX_LENGTH)) {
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

  return groupedIxs.map((instructions) => ({ instructions }));
}

export async function createExtendedEmptyPosition(
  dlmm: DLMM,
  lowerBinid: number,
  upperBinId: number,
  position: TransactionSigner,
  owner: TransactionSigner,
) {
  const basePositionWidth = Math.min(
    upperBinId - lowerBinid + 1,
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
  const enablePositionPermissionlessClaimFeeIx =
    getSetPermissionlessOperationBitsInstruction(
      {
        position,
        owner,
        ...(await getEventAccounts(dlmm)),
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
  const createPositionIx = await getInitializePositionIx(
    dlmm,
    position,
    user,
    lowerBinId,
    basePositionWidth,
  );

  const extendedBinCount = getExtendedPositionBinCount(lowerBinId, upperBinId);
  if (extendedBinCount === 0) return [createPositionIx];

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
  const groupedIxs: Instruction[][] = [];
  const eventAccounts = await getEventAccounts(dlmm);

  // One instruction resizes at most MAX_RESIZE_LENGTH bins, to stay within the stack size limit
  for (let i = 0; i < length; i += Number(MAX_RESIZE_LENGTH)) {
    const instruction = getIncreasePositionLengthInstruction(
      {
        lbPair: dlmm.pubkey,
        position,
        owner: positionOwner,
        funder,
        ...eventAccounts,
        lengthToAdd: Math.min(length - i, Number(MAX_RESIZE_LENGTH)),
        side: Number(side),
      },
      { programAddress: dlmm.programAddress },
    );

    groupedIxs.push([
      allowParallelExecution ? withUniqueAccount(instruction) : instruction,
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
  rewardMint0: Account<Mint> | null | undefined,
  rewardMint1: Account<Mint> | null | undefined,
  binArrayMap: Map<String, BinArray>,
): Promise<PositionData> {
  const lowerBinId = position.lowerBinId();
  const upperBinId = position.upperBinId();
  const posShares = position.liquidityShares();
  const feeInfos = position.feeInfos();
  const positionRewardInfos = position.rewardInfos();

  const tokenScale = TokenScale.fromMints(
    baseMint,
    quoteMint,
    Number(clock.unixTimestamp),
  );

  const bins = await getBinsInRange(
    position.lbPair(),
    lbPair,
    lowerBinId,
    upperBinId,
    baseMint.data.decimals,
    quoteMint.data.decimals,
    binArrayMap,
    programAddress,
    tokenScale,
  );

  const hasRewards = !isSupportLimitOrder(lbPair);
  const positionData: PositionBinData[] = [];

  let totalXAmount = new Decimal(0);
  let totalYAmount = new Decimal(0);
  let feeX = 0n;
  let feeY = 0n;
  const rewards = [0n, 0n];

  bins.forEach((bin, idx) => {
    const binSupply = bin.supply;
    const posShare = posShares[idx];
    const posBinRewardInfo = positionRewardInfos[idx];
    const feeInfo = feeInfos[idx];

    const positionXAmount =
      binSupply === 0n ? 0n : (posShare * bin.xAmount) / binSupply;
    const positionYAmount =
      binSupply === 0n ? 0n : (posShare * bin.yAmount) / binSupply;

    totalXAmount = totalXAmount.add(new Decimal(positionXAmount.toString()));
    totalYAmount = totalYAmount.add(new Decimal(positionYAmount.toString()));

    const getNewFee = (perTokenStored: bigint, perTokenComplete: bigint) =>
      posShare === 0n
        ? 0n
        : mulShr(
            posShare >> BigInt(SCALE_OFFSET),
            wrappingSubU128(perTokenStored, perTokenComplete),
            SCALE_OFFSET,
            Rounding.Down,
          );

    const claimableFeeX =
      getNewFee(bin.feeAmountXPerTokenStored, feeInfo.feeXPerTokenComplete) +
      feeInfo.feeXPending;
    const claimableFeeY =
      getNewFee(bin.feeAmountYPerTokenStored, feeInfo.feeYPerTokenComplete) +
      feeInfo.feeYPending;

    feeX += claimableFeeX;
    feeY += claimableFeeY;

    const claimableRewardsInBin = [0n, 0n];

    if (hasRewards) {
      for (let j = 0; j < claimableRewardsInBin.length; j++) {
        const pairRewardInfo = lbPair.rewardInfos[j];
        if (pairRewardInfo.mint === DEFAULT_ADDRESS) continue;

        let rewardPerTokenStored = bin.rewardPerTokenStored[j];
        const liquiditySupply = bin.supply >> BigInt(SCALE_OFFSET);

        // The active bin has accrued rewards since the pair was last updated
        if (bin.binId == lbPair.activeId && liquiditySupply > 0n) {
          const currentTime = BigInt(
            Math.min(
              Number(clock.unixTimestamp),
              Number(pairRewardInfo.rewardDurationEnd),
            ),
          );
          const delta = currentTime - pairRewardInfo.lastUpdateTime;
          rewardPerTokenStored +=
            (pairRewardInfo.rewardRate * delta) / liquiditySupply;
        }

        const delta = wrappingSubU128(
          rewardPerTokenStored,
          posBinRewardInfo.rewardPerTokenCompletes[j],
        );
        const newReward =
          posShare === 0n
            ? 0n
            : mulShr(
                delta,
                posShare >> BigInt(SCALE_OFFSET),
                SCALE_OFFSET,
                Rounding.Down,
              );

        claimableRewardsInBin[j] =
          newReward + posBinRewardInfo.rewardPendings[j];
        rewards[j] += claimableRewardsInBin[j];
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

  const excludeTransferFee = (amount: bigint, mint: Account<Mint>) =>
    calculateTransferFeeExcludedAmount(amount, mint, clock.epoch).amount;

  const [rewardOne, rewardTwo] = rewards;

  return {
    totalXAmount: totalXAmount.toString(),
    totalYAmount: totalYAmount.toString(),
    totalXAmountScaled: tokenScale.scaleAmount(totalXAmount, true).toString(),
    totalYAmountScaled: tokenScale.scaleAmount(totalYAmount, false).toString(),
    positionBinData: positionData,
    lastUpdatedAt: position.lastUpdatedAt(),
    lowerBinId,
    upperBinId,
    feeX,
    feeY,
    feeXScaled: BigInt(tokenScale.scaleAmount(feeX, true).floor().toFixed(0)),
    feeYScaled: BigInt(tokenScale.scaleAmount(feeY, false).floor().toFixed(0)),
    rewardOne,
    rewardTwo,
    feeOwner: position.feeOwner(),
    totalClaimedFeeXAmount: position.totalClaimedFeeXAmount(),
    totalClaimedFeeYAmount: position.totalClaimedFeeYAmount(),
    totalXAmountExcludeTransferFee: excludeTransferFee(
      BigInt(totalXAmount.floor().toFixed()),
      baseMint,
    ),
    totalYAmountExcludeTransferFee: excludeTransferFee(
      BigInt(totalYAmount.floor().toFixed()),
      quoteMint,
    ),
    rewardOneExcludeTransferFee: rewardMint0
      ? excludeTransferFee(rewardOne, rewardMint0)
      : 0n,
    rewardTwoExcludeTransferFee: rewardMint1
      ? excludeTransferFee(rewardTwo, rewardMint1)
      : 0n,
    feeXExcludeTransferFee: excludeTransferFee(feeX, baseMint),
    feeYExcludeTransferFee: excludeTransferFee(feeY, quoteMint),
    owner: position.owner(),
  };
}
