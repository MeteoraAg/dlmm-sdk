import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  Address,
  address,
  assertAccountExists,
  containsBytes,
  fetchEncodedAccount,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import {
  ALT_ADDRESS,
  BASIS_POINT_MAX,
  DEFAULT_ADDRESS,
  DEFAULT_BIN_PER_POSITION,
  MAX_ACTIVE_BIN_SLIPPAGE,
  MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX,
  MAX_BINS_PER_POSITION,
  MAX_RESIZE_LENGTH,
  NATIVE_MINT,
  POSITION_MAX_LENGTH,
  SCALE_OFFSET,
} from "../constants";
import { type DLMM } from "../dlmm";
import {
  decodePositionV2,
  getAddLiquidityByStrategy2Instruction,
  getAddLiquidityByWeight2Instruction,
  getAddLiquidityByWeightInstruction,
  getAddLiquidityOneSideInstruction,
  getClaimFee2Instruction,
  getClaimReward2Instruction,
  getClosePositionIfEmptyInstruction,
  getIncreasePositionLength2Instruction,
  getInitializePosition2Instruction,
  getInitializePositionInstruction,
  getRemoveLiquidityByRange2Instruction,
  POSITION_V2_DISCRIMINATOR,
} from "../generated";
import { chunkedGetMultipleAccountInfos } from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { chunkDepositWithRebalanceEndpoint } from "../helpers/chunkDeposit";
import { deriveBinArray, deriveEventAuthority } from "../helpers/derive";
import {
  chunkBinIds,
  chunkBinRange,
  getBinArrayAccountMetasCoverage,
  getBinArrayIndexesCoverage,
} from "../helpers/position";
import { type IPosition, wrapPosition } from "../helpers/positionWrapper";
import { getAndCapMaxActiveBinSlippage } from "../helpers/slippage";
import {
  getOrCreateATAInstruction,
  unwrapSOLInstruction,
  wrapSOLInstruction,
} from "../helpers/token";
import {
  getBinCount,
  getPositionCountByBinCount,
  range,
} from "../helpers/utils";
import {
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
} from "../math/liquidityStrategy";
import { getQPriceFromId } from "../math/price";
import { toStrategyParameters } from "../math/strategy";
import { toWeightDistribution } from "../math/weight";
import {
  Bin,
  BinAndAmount,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse2,
  LiquidityOneSideParameter,
  LiquidityParameterByStrategy,
  LiquidityParameterByWeight,
  MEMO_PROGRAM_ID,
  ProgramStrategyParameter,
  ResizeSide,
  ShrinkMode,
  StrategyParameters,
  TAddLiquidityParams,
  TAddLiquidityParamsByStrategy,
  TInitializePositionAndAddLiquidityParams,
  TInitializePositionAndAddLiquidityParamsByStrategy,
} from "../types";
import { createBinArraysIfNeeded, getBins } from "./bins";
import { decreasePositionLength, increasePositionLengthIxs } from "./position";
import { getRewardTransferHookAccounts } from "./transferHook";

const SYSVAR_RENT_ADDRESS = address(
  "SysvarRent111111111111111111111111111111111",
);

export interface RemoveLiquidityParams {
  user: TransactionSigner;
  position: Address;
  fromBinId: number;
  toBinId: number;
  bps: number;
  shouldClaimAndClose?: boolean;
  skipUnwrapSOL?: boolean;
}

export async function initializeMultiplePositionAndAddLiquidityByStrategy2(
  dlmm: DLMM,
  positionKeypairGenerator: (count: number) => Promise<TransactionSigner[]>,
  totalXAmount: bigint,
  totalYAmount: bigint,
  strategy: StrategyParameters,
  owner: TransactionSigner,
  payer: TransactionSigner,
  slippagePercentage: number,
  altAddress?: Address,
): Promise<InitializeMultiplePositionAndAddLiquidityByStrategyResponse2> {
  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippagePercentage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  const { minBinId, maxBinId } = strategy;

  const binCount = getBinCount(minBinId, maxBinId);

  const defaultAltAddressString = altAddress ?? ALT_ADDRESS[dlmm.opt?.cluster];

  if (defaultAltAddressString) {
    altAddress = address(defaultAltAddressString);
  }

  const maxResizeIxAllowed = altAddress ? 5 : 3; // 525:343 bins will not exceed transaction limit. This is based on worst case where tokens are SOL + token 2022 with hook (1 account)

  const maxBinPerParallelizedPosition =
    Number(DEFAULT_BIN_PER_POSITION) +
    Number(MAX_RESIZE_LENGTH) * maxResizeIxAllowed;

  const positionCount = Math.ceil(binCount / maxBinPerParallelizedPosition);

  const positionKeypairs = await positionKeypairGenerator(positionCount);

  const liquidityStrategyParameters = buildLiquidityStrategyParameters(
    totalXAmount,
    totalYAmount,
    minBinId - dlmm.lbPair.activeId,
    maxBinId - dlmm.lbPair.activeId,
    dlmm.lbPair.binStep,
    strategy.singleSidedX,
    dlmm.lbPair.activeId,
    getLiquidityStrategyParameterBuilder(strategy.strategyType),
  );

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  let startBinId = minBinId;

  const response: InitializeMultiplePositionAndAddLiquidityByStrategyResponse2 =
    { instructionsByPositions: [], lookupTableAddress: altAddress };

  for (const position of positionKeypairs) {
    const txsIxs: Instruction[][] = [];

    const endBinId = Math.min(
      startBinId + maxBinPerParallelizedPosition - 1,
      maxBinId,
    );

    const finalPositionWidth = endBinId - startBinId + 1;

    const initialPositionWidth =
      finalPositionWidth > Number(DEFAULT_BIN_PER_POSITION)
        ? Number(DEFAULT_BIN_PER_POSITION)
        : finalPositionWidth;

    const initPositionIx = getInitializePosition2Instruction(
      {
        position,
        lbPair: dlmm.pubkey,
        owner,
        payer,
        eventAuthority,
        program: dlmm.programAddress,
        lowerBinId: startBinId,
        width: initialPositionWidth,
      },
      { programAddress: dlmm.programAddress },
    );

    const extendPositionIxs: Instruction[] = [];

    let currentEndBinId = startBinId + initialPositionWidth - 1;
    while (true) {
      if (currentEndBinId == endBinId) break;

      currentEndBinId = Math.min(
        currentEndBinId + Number(MAX_RESIZE_LENGTH),
        endBinId,
      );

      const increaseLengthIx = getIncreasePositionLength2Instruction(
        {
          lbPair: dlmm.pubkey,
          position: position.address,
          funder: payer,
          owner,
          eventAuthority,
          program: dlmm.programAddress,
          minimumUpperBinId: currentEndBinId,
        },
        { programAddress: dlmm.programAddress },
      );

      extendPositionIxs.push(increaseLengthIx);
    }

    const addLiquidityIxs = await chunkDepositWithRebalanceEndpoint(
      dlmm,
      strategy,
      slippagePercentage,
      maxActiveBinSlippage,
      position.address,
      startBinId,
      endBinId,
      liquidityStrategyParameters,
      owner,
      payer,
      true,
      dlmm.opt?.skipSolWrappingOperation,
    );

    for (const instructions of addLiquidityIxs) {
      const txIxs: Instruction[] = [];
      txIxs.push(initPositionIx);
      txIxs.push(...extendPositionIxs);
      txIxs.push(...instructions);

      txsIxs.push(txIxs);
    }

    response.instructionsByPositions.push({
      positionKeypair: position,
      transactionInstructions: txsIxs,
    });

    startBinId = endBinId + 1;
  }

  return response;
}

export async function initializeMultiplePositionAndAddLiquidityByStrategy(
  dlmm: DLMM,
  positionKeypairGenerator: (count: number) => Promise<TransactionSigner[]>,
  totalXAmount: bigint,
  totalYAmount: bigint,
  strategy: StrategyParameters,
  owner: TransactionSigner,
  payer: TransactionSigner,
  slippagePercentage: number,
): Promise<InitializeMultiplePositionAndAddLiquidityByStrategyResponse> {
  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippagePercentage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  const { minBinId, maxBinId } = strategy;
  const binCount = getBinCount(minBinId, maxBinId);
  const positionCount = getPositionCountByBinCount(binCount);

  const positionKeypairs = await positionKeypairGenerator(positionCount);

  const liquidityStrategyParameters = buildLiquidityStrategyParameters(
    totalXAmount,
    totalYAmount,
    minBinId - dlmm.lbPair.activeId,
    maxBinId - dlmm.lbPair.activeId,
    dlmm.lbPair.binStep,
    strategy.singleSidedX,
    dlmm.lbPair.activeId,
    getLiquidityStrategyParameterBuilder(strategy.strategyType),
  );

  const instructionsByPositions = [];
  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);
  let startBinId = minBinId;

  const initializeAtaIxs: Instruction[] = [];

  if (dlmm.tokenX.publicKey !== NATIVE_MINT) {
    const [ownerAtaX] = await findAssociatedTokenPda({
      mint: dlmm.tokenX.publicKey,
      owner: owner.address,
      tokenProgram: dlmm.tokenX.owner,
    });
    initializeAtaIxs.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer,
        ata: ownerAtaX,
        owner: owner.address,
        mint: dlmm.tokenX.publicKey,
        tokenProgram: dlmm.tokenX.owner,
      }),
    );
  }

  if (dlmm.tokenY.publicKey !== NATIVE_MINT) {
    const [ownerAtaY] = await findAssociatedTokenPda({
      mint: dlmm.tokenY.publicKey,
      owner: owner.address,
      tokenProgram: dlmm.tokenY.owner,
    });
    initializeAtaIxs.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer,
        ata: ownerAtaY,
        owner: owner.address,
        mint: dlmm.tokenY.publicKey,
        tokenProgram: dlmm.tokenY.owner,
      }),
    );
  }

  for (const position of positionKeypairs) {
    const endBinId = Math.min(
      startBinId + Number(MAX_BINS_PER_POSITION) - 1,
      maxBinId,
    );

    const binCount = getBinCount(startBinId, endBinId);
    const positionWidth = Math.min(binCount, Number(DEFAULT_BIN_PER_POSITION));

    const initPositionIx = getInitializePositionInstruction(
      {
        position,
        lbPair: dlmm.pubkey,
        owner,
        payer,
        rent: SYSVAR_RENT_ADDRESS,
        eventAuthority,
        program: dlmm.programAddress,
        lowerBinId: startBinId,
        width: positionWidth,
      },
      { programAddress: dlmm.programAddress },
    );

    const chunkedAddLiquidityIx = await chunkDepositWithRebalanceEndpoint(
      dlmm,
      strategy,
      slippagePercentage,
      maxActiveBinSlippage,
      position.address,
      startBinId,
      endBinId,
      liquidityStrategyParameters,
      owner,
      payer,
      false,
      dlmm.opt?.skipSolWrappingOperation,
    );

    instructionsByPositions.push({
      positionKeypair: position,
      initializePositionIx: initPositionIx,
      initializeAtaIxs,
      addLiquidityIxs: chunkedAddLiquidityIx,
    });

    startBinId = endBinId + 1;
  }

  return {
    instructionsByPositions,
  };
}

/** The bins that hold liquidity or unclaimed fees or rewards of the position. */
function getHeldBinIds(position: IPosition): number[] {
  const feeInfos = position.feeInfos();
  const rewardInfos = position.rewardInfos();
  return position.liquidityShares().flatMap((share, index) => {
    const { feeXPending, feeYPending } = feeInfos[index];
    const { rewardPendings } = rewardInfos[index];
    const isHeld = [share, feeXPending, feeYPending, ...rewardPendings].some(
      (amount) => amount > 0n,
    );
    return isHeld ? [position.lowerBinId() + index] : [];
  });
}

export async function addLiquidityByStrategyChunkable(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    strategy,
    user,
    slippage,
  }: TAddLiquidityParamsByStrategy,
): Promise<{ instructions: Instruction[] }[]> {
  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  const { minBinId, maxBinId } = strategy;

  const liquidityStrategyParameters = buildLiquidityStrategyParameters(
    totalXAmount,
    totalYAmount,
    minBinId - dlmm.lbPair.activeId,
    maxBinId - dlmm.lbPair.activeId,
    dlmm.lbPair.binStep,
    strategy.singleSidedX,
    dlmm.lbPair.activeId,
    getLiquidityStrategyParameterBuilder(strategy.strategyType),
  );

  const [positionAccount] = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
    positionPubKey,
  ]);
  const position = positionAccount.exists
    ? wrapPosition(positionPubKey, positionAccount)
    : null;
  const heldBinIds = position ? getHeldBinIds(position) : [];
  const keepsBins = heldBinIds.length > 0;
  // An empty position moves to the deposit, so it drops the bins on the side it comes from
  const movesDown =
    position !== null && !keepsBins && maxBinId < position.lowerBinId();

  const chunkedAddLiquidityIx = await chunkDepositWithRebalanceEndpoint(
    dlmm,
    strategy,
    slippage ?? 0,
    maxActiveBinSlippage,
    positionPubKey,
    minBinId,
    maxBinId,
    liquidityStrategyParameters,
    user,
    user,
    true,
    dlmm.opt?.skipSolWrappingOperation,
    movesDown ? ShrinkMode.NoShrinkLeft : ShrinkMode.NoShrinkRight,
  );

  if (position) {
    // Each chunk below the position continues from the one above it
    const chunksBelow = chunkBinRange(minBinId, maxBinId).filter(
      ({ lowerBinId }) => lowerBinId < position.lowerBinId(),
    ).length;
    chunkedAddLiquidityIx.unshift(
      ...chunkedAddLiquidityIx.splice(0, chunksBelow).reverse(),
    );

    if (keepsBins) {
      const gapAbove = minBinId - position.upperBinId() - 1;
      const gapBelow = position.lowerBinId() - maxBinId - 1;
      // The deposit can only add MAX_RESIZE_LENGTH bins, and needs the bin array of each one
      const growPositionIxs = await increasePositionLengthIxs(
        dlmm,
        positionPubKey,
        gapAbove > 0 ? ResizeSide.Upper : ResizeSide.Lower,
        Math.max(gapAbove, gapBelow, 0),
        user,
        user,
        false,
      );
      chunkedAddLiquidityIx[0].unshift(...growPositionIxs.flat());
    }

    const extendsBelow = minBinId < position.lowerBinId();
    const emptyBins = extendsBelow
      ? position.upperBinId() -
        Math.max(maxBinId, heldBinIds.at(-1) ?? maxBinId)
      : Math.min(minBinId, heldBinIds[0] ?? minBinId) - position.lowerBinId();
    const excessBins =
      getBinCount(
        Math.min(minBinId, position.lowerBinId()),
        Math.max(maxBinId, position.upperBinId()),
      ) - Number(POSITION_MAX_LENGTH);
    const binsToRemove = Math.min(emptyBins, excessBins);
    // The position cannot pass POSITION_MAX_LENGTH, so empty bins on the other side are removed before it grows
    if ((keepsBins || (extendsBelow && !movesDown)) && binsToRemove > 0) {
      const shrinkPositionTxs = await decreasePositionLength(
        dlmm,
        positionPubKey,
        extendsBelow ? ResizeSide.Upper : ResizeSide.Lower,
        binsToRemove,
        user,
        false,
      );
      chunkedAddLiquidityIx.unshift(
        shrinkPositionTxs.flatMap(({ instructions }) => instructions),
      );
    }
  }

  return chunkedAddLiquidityIx.map((ixs) => {
    return { instructions: ixs };
  });
}

export async function initializePositionAndAddLiquidityByStrategy(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    strategy,
    user,
    slippage,
  }: TInitializePositionAndAddLiquidityParamsByStrategy,
) {
  const { maxBinId, minBinId } = strategy;

  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];
  const initializePositionIx = getInitializePositionInstruction(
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
  preInstructions.push(initializePositionIx);

  const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);

  const binArrayAccountMetas = await getBinArrayAccountMetasCoverage(
    minBinId,
    maxBinId,
    dlmm.pubkey,
    dlmm.programAddress,
  );

  const createBinArrayIxs = await createBinArraysIfNeeded(
    dlmm,
    binArrayIndexes,
    user,
  );
  preInstructions.push(...createBinArrayIxs);

  const [
    { ataPubKey: userTokenX, ix: createPayerTokenXIx },
    { ataPubKey: userTokenY, ix: createPayerTokenYIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenX.publicKey,
      user.address,
      dlmm.tokenX.owner,
      user,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenY.publicKey,
      user.address,
      dlmm.tokenY.owner,
      user,
    ),
  ]);
  createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
  createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

  if (
    dlmm.tokenX.publicKey === NATIVE_MINT &&
    totalXAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

    preInstructions.push(...wrapSOLIx);
  }

  if (
    dlmm.tokenY.publicKey === NATIVE_MINT &&
    totalYAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

    preInstructions.push(...wrapSOLIx);
  }

  const postInstructions: Array<Instruction> = [];
  if (
    [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
  const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

  const useExtension =
    isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
    isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

  const binArrayBitmapExtension = useExtension
    ? (await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress))[0]
    : null;

  const activeId = dlmm.lbPair.activeId;

  const strategyParameters: LiquidityParameterByStrategy["strategyParameters"] =
    toStrategyParameters(strategy) as ProgramStrategyParameter;

  const liquidityParams: LiquidityParameterByStrategy = {
    amountX: totalXAmount,
    amountY: totalYAmount,
    activeId,
    maxActiveBinSlippage,
    strategyParameters,
  };

  const addLiquidityAccounts = {
    position: positionPubKey.address,
    lbPair: dlmm.pubkey,
    userTokenX,
    userTokenY,
    reserveX: dlmm.lbPair.reserveX,
    reserveY: dlmm.lbPair.reserveY,
    tokenXMint: dlmm.lbPair.tokenXMint,
    tokenYMint: dlmm.lbPair.tokenYMint,
    binArrayBitmapExtension,
    sender: user,
    tokenXProgram: dlmm.tokenX.owner,
    tokenYProgram: dlmm.tokenY.owner,
    eventAuthority,
    program: dlmm.programAddress,
  };

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(user.address, "toPool", "toPool");

  const addLiquidityIx = getAddLiquidityByStrategy2Instruction(
    {
      ...addLiquidityAccounts,
      liquidityParameter: liquidityParams,
      remainingAccountsInfo: { slices },
    },
    { programAddress: dlmm.programAddress },
  );

  const instructions = [
    ...preInstructions,
    {
      ...addLiquidityIx,
      accounts: [
        ...addLiquidityIx.accounts,
        ...transferHookAccounts,
        ...binArrayAccountMetas,
      ],
    },
    ...postInstructions,
  ];

  return { instructions };
}

export async function initializePositionAndAddLiquidityByWeight(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    xYAmountDistribution,
    user,
    slippage,
  }: TInitializePositionAndAddLiquidityParams,
): Promise<
  { instructions: Instruction[] } | { instructions: Instruction[] }[]
> {
  const { lowerBinId, upperBinId, binIds } =
    processXYAmountDistribution(xYAmountDistribution);

  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  if (upperBinId >= lowerBinId + Number(DEFAULT_BIN_PER_POSITION)) {
    throw new Error(
      `Position must be within a range of 1 to ${Number(DEFAULT_BIN_PER_POSITION)} bins.`,
    );
  }

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Array<Instruction> = [];
  const initializePositionIx = getInitializePositionInstruction(
    {
      payer: user,
      position: positionPubKey,
      lbPair: dlmm.pubkey,
      owner: user,
      rent: SYSVAR_RENT_ADDRESS,
      eventAuthority,
      program: dlmm.programAddress,
      lowerBinId,
      width: upperBinId - lowerBinId + 1,
    },
    { programAddress: dlmm.programAddress },
  );
  preInstructions.push(initializePositionIx);

  const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
  const [binArrayLower] = await deriveBinArray(
    dlmm.pubkey,
    lowerBinArrayIndex,
    dlmm.programAddress,
  );

  const upperBinArrayIndex = [
    lowerBinArrayIndex + 1n,
    binIdToBinArrayIndex(upperBinId),
  ].reduce((a, b) => (a > b ? a : b));
  const [binArrayUpper] = await deriveBinArray(
    dlmm.pubkey,
    upperBinArrayIndex,
    dlmm.programAddress,
  );

  const createBinArrayIxs = await createBinArraysIfNeeded(
    dlmm,
    [lowerBinArrayIndex, upperBinArrayIndex],
    user,
  );
  preInstructions.push(...createBinArrayIxs);

  const [
    { ataPubKey: userTokenX, ix: createPayerTokenXIx },
    { ataPubKey: userTokenY, ix: createPayerTokenYIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenX.publicKey,
      user.address,
      dlmm.tokenX.owner,
      user,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenY.publicKey,
      user.address,
      dlmm.tokenY.owner,
      user,
    ),
  ]);
  createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
  createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

  if (
    dlmm.tokenX.publicKey === NATIVE_MINT &&
    totalXAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

    preInstructions.push(...wrapSOLIx);
  }

  if (
    dlmm.tokenY.publicKey === NATIVE_MINT &&
    totalYAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

    preInstructions.push(...wrapSOLIx);
  }

  const postInstructions: Array<Instruction> = [];
  if (
    [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  const minBinId = Math.min(...binIds);
  const maxBinId = Math.max(...binIds);

  const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
  const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

  const useExtension =
    isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
    isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

  const binArrayBitmapExtension = useExtension
    ? (await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress))[0]
    : null;

  const activeId = dlmm.lbPair.activeId;

  const binLiquidityDist: LiquidityParameterByWeight["binLiquidityDist"] =
    toWeightDistribution(
      totalXAmount,
      totalYAmount,
      xYAmountDistribution.map((item) => ({
        binId: item.binId,
        xAmountBpsOfTotal: item.xAmountBpsOfTotal,
        yAmountBpsOfTotal: item.yAmountBpsOfTotal,
      })),
      dlmm.lbPair.binStep,
    );

  if (binLiquidityDist.length === 0) {
    throw new Error("No liquidity to add");
  }

  const liquidityParams: LiquidityParameterByWeight = {
    amountX: totalXAmount,
    amountY: totalYAmount,
    binLiquidityDist,
    activeId,
    maxActiveBinSlippage,
  };

  const addLiquidityAccounts = {
    position: positionPubKey.address,
    lbPair: dlmm.pubkey,
    userTokenX,
    userTokenY,
    reserveX: dlmm.lbPair.reserveX,
    reserveY: dlmm.lbPair.reserveY,
    tokenXMint: dlmm.lbPair.tokenXMint,
    tokenYMint: dlmm.lbPair.tokenYMint,
    binArrayLower,
    binArrayUpper,
    binArrayBitmapExtension,
    sender: user,
    tokenXProgram: TOKEN_PROGRAM_ADDRESS,
    tokenYProgram: TOKEN_PROGRAM_ADDRESS,
    eventAuthority,
    program: dlmm.programAddress,
  };

  const oneSideLiquidityParams: LiquidityOneSideParameter = {
    amount: totalXAmount === 0n ? totalYAmount : totalXAmount,
    activeId,
    maxActiveBinSlippage,
    binLiquidityDist,
  };

  const oneSideAddLiquidityAccounts = {
    binArrayLower,
    binArrayUpper,
    lbPair: dlmm.pubkey,
    binArrayBitmapExtension,
    sender: user,
    position: positionPubKey.address,
    reserve: totalXAmount === 0n ? dlmm.lbPair.reserveY : dlmm.lbPair.reserveX,
    tokenMint:
      totalXAmount === 0n ? dlmm.lbPair.tokenYMint : dlmm.lbPair.tokenXMint,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    userToken: totalXAmount === 0n ? userTokenY : userTokenX,
    eventAuthority,
    program: dlmm.programAddress,
  };

  const isOneSideDeposit = totalXAmount === 0n || totalYAmount === 0n;
  const addLiqIx = isOneSideDeposit
    ? getAddLiquidityOneSideInstruction(
        {
          ...oneSideAddLiquidityAccounts,
          liquidityParameter: oneSideLiquidityParams,
        },
        { programAddress: dlmm.programAddress },
      )
    : getAddLiquidityByWeightInstruction(
        { ...addLiquidityAccounts, liquidityParameter: liquidityParams },
        { programAddress: dlmm.programAddress },
      );

  if (xYAmountDistribution.length < MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX) {
    const instructions = [...preInstructions, addLiqIx, ...postInstructions];

    return { instructions };
  }

  const mainInstructions = [addLiqIx];

  const transactions: { instructions: Instruction[] }[] = [];

  if (preInstructions.length) {
    transactions.push({ instructions: preInstructions });
  }

  transactions.push({ instructions: mainInstructions });

  if (postInstructions.length) {
    transactions.push({ instructions: postInstructions });
  }

  return transactions;
}

export async function addLiquidityByStrategy(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    strategy,
    user,
    slippage,
  }: TAddLiquidityParamsByStrategy,
): Promise<{
  instructions: Instruction[];
}> {
  const { maxBinId, minBinId } = strategy;

  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];

  const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
  const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

  const useExtension =
    isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
    isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

  const binArrayBitmapExtension = useExtension
    ? (await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress))[0]
    : null;

  const strategyParameters: LiquidityParameterByStrategy["strategyParameters"] =
    toStrategyParameters(strategy) as ProgramStrategyParameter;

  const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);

  const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
    minBinId,
    maxBinId,
    dlmm.pubkey,
    dlmm.programAddress,
  );

  const createBinArrayIxs = await createBinArraysIfNeeded(
    dlmm,
    binArrayIndexes,
    user,
  );
  preInstructions.push(...createBinArrayIxs);

  const [
    { ataPubKey: userTokenX, ix: createPayerTokenXIx },
    { ataPubKey: userTokenY, ix: createPayerTokenYIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenX.publicKey,
      user.address,
      dlmm.tokenX.owner,
      user,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenY.publicKey,
      user.address,
      dlmm.tokenY.owner,
      user,
    ),
  ]);

  createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
  createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

  if (
    dlmm.tokenX.publicKey === NATIVE_MINT &&
    totalXAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

    preInstructions.push(...wrapSOLIx);
  }

  if (
    dlmm.tokenY.publicKey === NATIVE_MINT &&
    totalYAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

    preInstructions.push(...wrapSOLIx);
  }

  const postInstructions: Array<Instruction> = [];
  if (
    [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  const liquidityParams: LiquidityParameterByStrategy = {
    amountX: totalXAmount,
    amountY: totalYAmount,
    activeId: dlmm.lbPair.activeId,
    maxActiveBinSlippage,
    strategyParameters,
  };

  const addLiquidityAccounts = {
    position: positionPubKey,
    lbPair: dlmm.pubkey,
    userTokenX,
    userTokenY,
    reserveX: dlmm.lbPair.reserveX,
    reserveY: dlmm.lbPair.reserveY,
    tokenXMint: dlmm.lbPair.tokenXMint,
    tokenYMint: dlmm.lbPair.tokenYMint,
    binArrayBitmapExtension,
    sender: user,
    tokenXProgram: dlmm.tokenX.owner,
    tokenYProgram: dlmm.tokenY.owner,
    eventAuthority,
    program: dlmm.programAddress,
  };

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(user.address, "toPool", "toPool");

  const addLiquidityIx = getAddLiquidityByStrategy2Instruction(
    {
      ...addLiquidityAccounts,
      liquidityParameter: liquidityParams,
      remainingAccountsInfo: { slices },
    },
    { programAddress: dlmm.programAddress },
  );

  const instructions = [
    ...preInstructions,
    {
      ...addLiquidityIx,
      accounts: [
        ...addLiquidityIx.accounts,
        ...transferHookAccounts,
        ...binArrayAccountsMeta,
      ],
    },
    ...postInstructions,
  ];

  return { instructions };
}

export async function addLiquidityByWeight2(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    xYAmountDistribution,
    user,
    slippage,
  }: TAddLiquidityParams,
  binPerChunk?: number,
): Promise<{ instructions: Instruction[] }[]> {
  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  const positionAccountInfo = await fetchEncodedAccount(
    dlmm.rpc,
    positionPubKey,
  );
  assertAccountExists(positionAccountInfo);
  if (!containsBytes(positionAccountInfo.data, POSITION_V2_DISCRIMINATOR, 0))
    throw new Error("Invalid account discriminator");
  const positionAccount = decodePositionV2(positionAccountInfo).data;

  const { lowerBinId, upperBinId, binIds } =
    processXYAmountDistribution(xYAmountDistribution);

  if (lowerBinId < positionAccount.lowerBinId)
    throw new Error(
      `Lower Bin ID (${lowerBinId}) lower than Position Lower Bin Id (${positionAccount.lowerBinId})`,
    );
  if (upperBinId > positionAccount.upperBinId)
    throw new Error(
      `Upper Bin ID (${upperBinId}) higher than Position Upper Bin Id (${positionAccount.upperBinId})`,
    );

  const [userTokenX] = await findAssociatedTokenPda({
    mint: dlmm.tokenX.mint.address,
    owner: user.address,
    tokenProgram: dlmm.tokenX.owner,
  });

  const [userTokenY] = await findAssociatedTokenPda({
    mint: dlmm.tokenY.mint.address,
    owner: user.address,
    tokenProgram: dlmm.tokenY.owner,
  });

  const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: user,
    ata: userTokenX,
    owner: user.address,
    mint: dlmm.lbPair.tokenXMint,
    tokenProgram: dlmm.tokenX.owner,
  });

  const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: user,
    ata: userTokenY,
    owner: user.address,
    mint: dlmm.lbPair.tokenYMint,
    tokenProgram: dlmm.tokenY.owner,
  });

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const fromBinId = Math.min(...binIds);
  const toBinId = Math.max(...binIds);

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(user.address, "toPool", "toPool");

  const chunkedBinRange = chunkBinRange(fromBinId, toBinId, binPerChunk);
  const groupedInstructions: Instruction[][] = [];
  const remainingXYAmountDistribution = [...xYAmountDistribution];

  for (const { lowerBinId, upperBinId } of chunkedBinRange) {
    const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
      lowerBinId,
      upperBinId,
      dlmm.pubkey,
      dlmm.programAddress,
    );

    const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
    const upperBinArrayIndex = binIdToBinArrayIndex(upperBinId);

    const useExtension =
      isOverflowDefaultBinArrayBitmap(lowerBinArrayIndex) ||
      isOverflowDefaultBinArrayBitmap(upperBinArrayIndex);

    const binArrayBitmapExtension = useExtension
      ? (
          await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress)
        )[0]
      : null;

    const binCount = upperBinId - lowerBinId + 1;
    const chunkedXYAmountDistribution = remainingXYAmountDistribution.splice(
      0,
      binCount,
    );

    const chunkedQuoteDistribution: { binId: number; yValue: bigint }[] = [];

    let totalChunkedXAmount = 0n;
    let totalChunkedYAmount = 0n;
    let totalYValue = 0n;

    for (let i = 0; i < chunkedXYAmountDistribution.length; i++) {
      const distribution = chunkedXYAmountDistribution[i];

      const yAmount =
        (totalYAmount * BigInt(distribution.yAmountBpsOfTotal)) /
        BigInt(BASIS_POINT_MAX);

      const xAmount =
        (totalXAmount * BigInt(distribution.xAmountBpsOfTotal)) /
        BigInt(BASIS_POINT_MAX);

      const binPrice = getQPriceFromId(distribution.binId, dlmm.lbPair.binStep);

      const yValueOfX =
        ((totalXAmount * BigInt(distribution.xAmountBpsOfTotal) * binPrice) >>
          BigInt(SCALE_OFFSET)) /
        BigInt(BASIS_POINT_MAX);

      totalChunkedXAmount = totalChunkedXAmount + xAmount;
      totalChunkedYAmount = totalChunkedYAmount + yAmount;
      totalYValue = totalYValue + (yAmount + yValueOfX);

      chunkedQuoteDistribution.push({
        binId: distribution.binId,
        yValue: yValueOfX + yAmount,
      });
    }

    const { activeId } = dlmm.lbPair;
    const isOneSideDeposit =
      totalChunkedXAmount === 0n || totalChunkedYAmount === 0n;

    // By weight, the program deposits one token over the active bin only when that bin holds no other token
    let skipActiveBin = false;
    if (isOneSideDeposit && lowerBinId <= activeId && activeId <= upperBinId) {
      const [{ xAmount, yAmount }] = await getBins(
        dlmm,
        dlmm.pubkey,
        activeId,
        activeId,
        dlmm.tokenX.mint.data.decimals,
        dlmm.tokenY.mint.data.decimals,
      );
      const [deposited, other] =
        totalChunkedYAmount === 0n ? [xAmount, yAmount] : [yAmount, xAmount];
      skipActiveBin = deposited === 0n || other > 0n;
    }

    const chunkedBinLiquidityDistribution = chunkedQuoteDistribution
      .filter(
        ({ binId, yValue }) =>
          yValue > 0n && !(skipActiveBin && binId === activeId),
      )
      .map(({ binId, yValue }) => {
        // Max weight = 65535
        const weight = (yValue * 65_535n) / totalYValue;
        return {
          binId,
          weight: Number(weight),
        };
      })
      .filter(({ weight }) => weight > 0);

    if (chunkedBinLiquidityDistribution.length === 0) continue;

    const preInstructions: Array<Instruction> = [
      createUserTokenXIx,
      createUserTokenYIx,
    ];
    const postInstructions: Array<Instruction> = [];

    const createBinArrayIxs = await createBinArraysIfNeeded(
      dlmm,
      [lowerBinArrayIndex, upperBinArrayIndex],
      user,
    );
    preInstructions.push(...createBinArrayIxs);

    if (
      dlmm.tokenX.publicKey === NATIVE_MINT &&
      totalChunkedXAmount !== 0n &&
      !dlmm.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(
        user,
        userTokenX,
        totalChunkedXAmount,
      );

      preInstructions.push(...wrapSOLIx);
    }

    if (
      dlmm.tokenY.publicKey === NATIVE_MINT &&
      totalChunkedYAmount !== 0n &&
      !dlmm.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(
        user,
        userTokenY,
        totalChunkedYAmount,
      );

      preInstructions.push(...wrapSOLIx);
    }

    if (
      [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
      !dlmm.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const addLiqIx = getAddLiquidityByWeight2Instruction(
      {
        position: positionPubKey,
        lbPair: dlmm.pubkey,
        userTokenX,
        userTokenY,
        reserveX: dlmm.lbPair.reserveX,
        reserveY: dlmm.lbPair.reserveY,
        tokenXMint: dlmm.lbPair.tokenXMint,
        tokenYMint: dlmm.lbPair.tokenYMint,
        sender: user,
        tokenXProgram: dlmm.tokenX.owner,
        tokenYProgram: dlmm.tokenY.owner,
        binArrayBitmapExtension,
        eventAuthority,
        program: dlmm.programAddress,
        liquidityParameter: {
          amountX: totalChunkedXAmount,
          amountY: totalChunkedYAmount,
          activeId: dlmm.lbPair.activeId,
          maxActiveBinSlippage,
          binLiquidityDist: chunkedBinLiquidityDistribution,
        },
        remainingAccountsInfo: {
          slices,
        },
      },
      { programAddress: dlmm.programAddress },
    );

    const instruction = [
      ...preInstructions,
      {
        ...addLiqIx,
        accounts: [
          ...addLiqIx.accounts,
          ...transferHookAccounts,
          ...binArrayAccountsMeta,
        ],
      },
      ...postInstructions,
    ];
    groupedInstructions.push(instruction);
  }

  if (groupedInstructions.length === 0) {
    throw new Error("No liquidity to add");
  }

  return groupedInstructions.map((ixs) => {
    return { instructions: ixs };
  });
}

export async function addLiquidityByWeight(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    xYAmountDistribution,
    user,
    slippage,
  }: TAddLiquidityParams,
): Promise<
  { instructions: Instruction[] } | { instructions: Instruction[] }[]
> {
  const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
    slippage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );

  const positionAccountInfo = await fetchEncodedAccount(
    dlmm.rpc,
    positionPubKey,
  );
  assertAccountExists(positionAccountInfo);
  if (!containsBytes(positionAccountInfo.data, POSITION_V2_DISCRIMINATOR, 0))
    throw new Error("Invalid account discriminator");
  const positionAccount = decodePositionV2(positionAccountInfo).data;
  const { lowerBinId, upperBinId, binIds } =
    processXYAmountDistribution(xYAmountDistribution);

  if (lowerBinId < positionAccount.lowerBinId)
    throw new Error(
      `Lower Bin ID (${lowerBinId}) lower than Position Lower Bin Id (${positionAccount.lowerBinId})`,
    );
  if (upperBinId > positionAccount.upperBinId)
    throw new Error(
      `Upper Bin ID (${upperBinId}) higher than Position Upper Bin Id (${positionAccount.upperBinId})`,
    );

  const minBinId = Math.min(...binIds);
  const maxBinId = Math.max(...binIds);

  const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
  const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

  const useExtension =
    isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
    isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

  const binArrayBitmapExtension = useExtension
    ? (await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress))[0]
    : null;

  const activeId = dlmm.lbPair.activeId;

  const binLiquidityDist: LiquidityParameterByWeight["binLiquidityDist"] =
    toWeightDistribution(
      totalXAmount,
      totalYAmount,
      xYAmountDistribution.map((item) => ({
        binId: item.binId,
        xAmountBpsOfTotal: item.xAmountBpsOfTotal,
        yAmountBpsOfTotal: item.yAmountBpsOfTotal,
      })),
      dlmm.lbPair.binStep,
    );

  if (binLiquidityDist.length === 0) {
    throw new Error("No liquidity to add");
  }

  const lowerBinArrayIndex = binIdToBinArrayIndex(positionAccount.lowerBinId);
  const [binArrayLower] = await deriveBinArray(
    dlmm.pubkey,
    lowerBinArrayIndex,
    dlmm.programAddress,
  );

  const upperBinArrayIndex = [
    lowerBinArrayIndex + 1n,
    binIdToBinArrayIndex(positionAccount.upperBinId),
  ].reduce((a, b) => (a > b ? a : b));
  const [binArrayUpper] = await deriveBinArray(
    dlmm.pubkey,
    upperBinArrayIndex,
    dlmm.programAddress,
  );

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];
  const createBinArrayIxs = await createBinArraysIfNeeded(
    dlmm,
    [lowerBinArrayIndex, upperBinArrayIndex],
    user,
  );
  preInstructions.push(...createBinArrayIxs);

  const [
    { ataPubKey: userTokenX, ix: createPayerTokenXIx },
    { ataPubKey: userTokenY, ix: createPayerTokenYIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenX.publicKey,
      user.address,
      dlmm.tokenX.owner,
      user,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenY.publicKey,
      user.address,
      dlmm.tokenY.owner,
      user,
    ),
  ]);
  createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
  createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

  if (
    dlmm.tokenX.publicKey === NATIVE_MINT &&
    totalXAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

    preInstructions.push(...wrapSOLIx);
  }

  if (
    dlmm.tokenY.publicKey === NATIVE_MINT &&
    totalYAmount !== 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

    preInstructions.push(...wrapSOLIx);
  }

  const postInstructions: Array<Instruction> = [];
  if (
    [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(user);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  const liquidityParams: LiquidityParameterByWeight = {
    amountX: totalXAmount,
    amountY: totalYAmount,
    binLiquidityDist,
    activeId,
    maxActiveBinSlippage,
  };

  const addLiquidityAccounts = {
    position: positionPubKey,
    lbPair: dlmm.pubkey,
    userTokenX,
    userTokenY,
    reserveX: dlmm.lbPair.reserveX,
    reserveY: dlmm.lbPair.reserveY,
    tokenXMint: dlmm.lbPair.tokenXMint,
    tokenYMint: dlmm.lbPair.tokenYMint,
    binArrayLower,
    binArrayUpper,
    binArrayBitmapExtension,
    sender: user,
    tokenXProgram: TOKEN_PROGRAM_ADDRESS,
    tokenYProgram: TOKEN_PROGRAM_ADDRESS,
    eventAuthority,
    program: dlmm.programAddress,
  };

  const oneSideLiquidityParams: LiquidityOneSideParameter = {
    amount: totalXAmount === 0n ? totalYAmount : totalXAmount,
    activeId,
    maxActiveBinSlippage,
    binLiquidityDist,
  };

  const oneSideAddLiquidityAccounts = {
    binArrayLower,
    binArrayUpper,
    lbPair: dlmm.pubkey,
    binArrayBitmapExtension,
    sender: user,
    position: positionPubKey,
    reserve: totalXAmount === 0n ? dlmm.lbPair.reserveY : dlmm.lbPair.reserveX,
    tokenMint:
      totalXAmount === 0n ? dlmm.lbPair.tokenYMint : dlmm.lbPair.tokenXMint,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    userToken: totalXAmount === 0n ? userTokenY : userTokenX,
    eventAuthority,
    program: dlmm.programAddress,
  };

  const isOneSideDeposit = totalXAmount === 0n || totalYAmount === 0n;
  const addLiqIx = isOneSideDeposit
    ? getAddLiquidityOneSideInstruction(
        {
          ...oneSideAddLiquidityAccounts,
          liquidityParameter: oneSideLiquidityParams,
        },
        { programAddress: dlmm.programAddress },
      )
    : getAddLiquidityByWeightInstruction(
        { ...addLiquidityAccounts, liquidityParameter: liquidityParams },
        { programAddress: dlmm.programAddress },
      );

  if (xYAmountDistribution.length < MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX) {
    const instructions = [...preInstructions, addLiqIx, ...postInstructions];

    return { instructions };
  }

  const mainInstructions = [addLiqIx];

  const transactions: { instructions: Instruction[] }[] = [];

  if (preInstructions.length) {
    transactions.push({ instructions: preInstructions });
  }

  transactions.push({ instructions: mainInstructions });

  if (postInstructions.length) {
    transactions.push({ instructions: postInstructions });
  }

  return transactions;
}

export async function removeLiquidity(
  dlmm: DLMM,
  {
    user,
    position,
    fromBinId,
    toBinId,
    bps,
    shouldClaimAndClose = false,
    skipUnwrapSOL = false,
  }: RemoveLiquidityParams,
): Promise<{ instructions: Instruction[] }[]> {
  const positionAccount = await fetchEncodedAccount(dlmm.rpc, position);
  assertAccountExists(positionAccount);

  const positionState = wrapPosition(position, positionAccount);

  const lbPair = positionState.lbPair();
  const owner = positionState.owner();
  const feeOwner = positionState.feeOwner();
  const liquidityShares = positionState.liquidityShares();
  const feeInfos = positionState.feeInfos();
  const rewardInfos = positionState.rewardInfos();

  const binDataWithBinId = liquidityShares.map((share, i) => {
    const feeInfo = feeInfos[i];
    const rewardInfo = rewardInfos[i];
    const hasFees =
      feeInfo && (feeInfo.feeXPending !== 0n || feeInfo.feeYPending !== 0n);
    const hasRewards =
      rewardInfo && rewardInfo.rewardPendings.some((pending) => pending !== 0n);
    return {
      share,
      binId: positionState.lowerBinId() + i,
      hasFeesOrRewards: hasFees || hasRewards,
    };
  });

  const binIdsWithLiquidity = binDataWithBinId.filter((bin) => {
    return bin.share !== 0n;
  });

  const binIdsWithLiquidityOrFees = binDataWithBinId.filter((bin) => {
    return bin.share !== 0n || bin.hasFeesOrRewards;
  });

  const hasLiquidity = binIdsWithLiquidity.length > 0;
  if (!hasLiquidity && !shouldClaimAndClose) {
    throw new Error("No liquidity to remove");
  }

  const activeBins = shouldClaimAndClose
    ? binIdsWithLiquidityOrFees
    : binIdsWithLiquidity;

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const closePositionIx = getClosePositionIfEmptyInstruction(
    {
      rentReceiver: owner, // Must be position owner
      position,
      sender: user,
      eventAuthority,
      program: dlmm.programAddress,
    },
    { programAddress: dlmm.programAddress },
  );

  // The bin arrays of a position that never had liquidity may not exist
  if (activeBins.length === 0) {
    return [{ instructions: [closePositionIx] }];
  }

  const walletToReceiveFee = feeOwner === DEFAULT_ADDRESS ? owner : feeOwner;

  const [[userTokenX], [userTokenY], [feeOwnerTokenX], [feeOwnerTokenY]] =
    await Promise.all([
      findAssociatedTokenPda({
        mint: dlmm.lbPair.tokenXMint,
        owner,
        tokenProgram: dlmm.tokenX.owner,
      }),
      findAssociatedTokenPda({
        mint: dlmm.lbPair.tokenYMint,
        owner,
        tokenProgram: dlmm.tokenY.owner,
      }),
      findAssociatedTokenPda({
        mint: dlmm.lbPair.tokenXMint,
        owner: walletToReceiveFee,
        tokenProgram: dlmm.tokenX.owner,
      }),
      findAssociatedTokenPda({
        mint: dlmm.lbPair.tokenYMint,
        owner: walletToReceiveFee,
        tokenProgram: dlmm.tokenY.owner,
      }),
    ]);

  const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: user,
    ata: userTokenX,
    owner,
    mint: dlmm.lbPair.tokenXMint,
    tokenProgram: dlmm.tokenX.owner,
  });

  const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: user,
    ata: userTokenY,
    owner,
    mint: dlmm.lbPair.tokenYMint,
    tokenProgram: dlmm.tokenY.owner,
  });

  const createFeeOwnerTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: user,
    ata: feeOwnerTokenX,
    owner: walletToReceiveFee,
    mint: dlmm.lbPair.tokenXMint,
    tokenProgram: dlmm.tokenX.owner,
  });

  const createFeeOwnerTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: user,
    ata: feeOwnerTokenY,
    owner: walletToReceiveFee,
    mint: dlmm.lbPair.tokenYMint,
    tokenProgram: dlmm.tokenY.owner,
  });

  const [
    { slices, accounts: transferHookAccounts },
    { slices: feeSlices, accounts: feeTransferHookAccounts },
  ] = await Promise.all([
    dlmm.getTransferHookAccounts(owner, "fromPool", "fromPool"),
    dlmm.getTransferHookAccounts(walletToReceiveFee, "fromPool", "fromPool"),
  ]);

  // Avoid to attempt to load uninitialized bin array on the program
  const chunkedBinRange = chunkBinIds(
    activeBins
      .map(({ binId }) => binId)
      .filter((binId) => binId >= fromBinId && binId <= toBinId),
  );
  const groupedInstructions: Instruction[][] = [];

  for (const { lowerBinId, upperBinId } of chunkedBinRange) {
    const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
      lowerBinId,
      upperBinId,
      dlmm.pubkey,
      dlmm.programAddress,
    );

    const preInstructions: Array<Instruction> = [];
    const postInstructions: Array<Instruction> = [];

    if (shouldClaimAndClose) {
      const claimSwapFeeIx = getClaimFee2Instruction(
        {
          lbPair: dlmm.pubkey,
          sender: user,
          position,
          reserveX: dlmm.lbPair.reserveX,
          reserveY: dlmm.lbPair.reserveY,
          tokenXMint: dlmm.tokenX.publicKey,
          tokenYMint: dlmm.tokenY.publicKey,
          userTokenX: feeOwnerTokenX,
          userTokenY: feeOwnerTokenY,
          tokenProgramX: dlmm.tokenX.owner,
          tokenProgramY: dlmm.tokenY.owner,
          memoProgram: MEMO_PROGRAM_ID,
          eventAuthority,
          program: dlmm.programAddress,
          minBinId: lowerBinId,
          maxBinId: upperBinId,
          remainingAccountsInfo: {
            slices: feeSlices,
          },
        },
        { programAddress: dlmm.programAddress },
      );

      preInstructions.push(createFeeOwnerTokenXIx);
      preInstructions.push(createFeeOwnerTokenYIx);
      postInstructions.push({
        ...claimSwapFeeIx,
        accounts: [
          ...claimSwapFeeIx.accounts,
          ...feeTransferHookAccounts,
          ...binArrayAccountsMeta,
        ],
      });

      for (let i = 0; i < 2; i++) {
        const rewardInfo = dlmm.lbPair.rewardInfos[i];
        if (!rewardInfo || rewardInfo.mint === DEFAULT_ADDRESS) continue;

        const [userRewardAccount] = await findAssociatedTokenPda({
          mint: rewardInfo.mint,
          owner,
          tokenProgram: dlmm.rewards[i].owner,
        });

        const createUserRewardAccountIx =
          getCreateAssociatedTokenIdempotentInstruction({
            payer: user,
            ata: userRewardAccount,
            owner,
            mint: rewardInfo.mint,
            tokenProgram: dlmm.rewards[i].owner,
          });

        preInstructions.push(createUserRewardAccountIx);

        const { slices, accounts: transferHookAccounts } =
          await getRewardTransferHookAccounts(dlmm, i, owner);

        const claimRewardIx = getClaimReward2Instruction(
          {
            lbPair: dlmm.pubkey,
            sender: user,
            position,
            rewardVault: rewardInfo.vault,
            rewardMint: rewardInfo.mint,
            tokenProgram: dlmm.rewards[i].owner,
            userTokenAccount: userRewardAccount,
            memoProgram: MEMO_PROGRAM_ID,
            eventAuthority,
            program: dlmm.programAddress,
            rewardIndex: BigInt(i),
            minBinId: lowerBinId,
            maxBinId: upperBinId,
            remainingAccountsInfo: {
              slices,
            },
          },
          { programAddress: dlmm.programAddress },
        );

        postInstructions.push({
          ...claimRewardIx,
          accounts: [
            ...claimRewardIx.accounts,
            ...transferHookAccounts,
            ...binArrayAccountsMeta,
          ],
        });
      }

      postInstructions.push(closePositionIx);
    }

    if (
      [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
      user.address === owner &&
      !skipUnwrapSOL &&
      !dlmm.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    preInstructions.push(createUserTokenXIx);
    preInstructions.push(createUserTokenYIx);

    const binArrayBitmapExtension = [lowerBinId, upperBinId].some((binId) =>
      isOverflowDefaultBinArrayBitmap(binIdToBinArrayIndex(binId)),
    )
      ? (
          await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress)
        )[0]
      : null;

    const instructions = [...preInstructions];

    if (hasLiquidity) {
      const removeLiquidityIx = getRemoveLiquidityByRange2Instruction(
        {
          position,
          lbPair,
          userTokenX,
          userTokenY,
          reserveX: dlmm.lbPair.reserveX,
          reserveY: dlmm.lbPair.reserveY,
          tokenXMint: dlmm.tokenX.publicKey,
          tokenYMint: dlmm.tokenY.publicKey,
          binArrayBitmapExtension,
          tokenXProgram: dlmm.tokenX.owner,
          tokenYProgram: dlmm.tokenY.owner,
          sender: user,
          memoProgram: MEMO_PROGRAM_ID,
          eventAuthority,
          program: dlmm.programAddress,
          fromBinId: lowerBinId,
          toBinId: upperBinId,
          bpsToRemove: bps,
          remainingAccountsInfo: {
            slices,
          },
        },
        { programAddress: dlmm.programAddress },
      );

      instructions.push({
        ...removeLiquidityIx,
        accounts: [
          ...removeLiquidityIx.accounts,
          ...transferHookAccounts,
          ...binArrayAccountsMeta,
        ],
      });
    }

    instructions.push(...postInstructions);

    groupedInstructions.push(instructions);
  }

  return groupedInstructions.map((ixs) => {
    return { instructions: ixs };
  });
}

/** Private method */
export function processXYAmountDistribution(
  xYAmountDistribution: BinAndAmount[],
) {
  let currentBinId: number | null = null;
  const xAmountDistribution: number[] = [];
  const yAmountDistribution: number[] = [];
  const binIds: number[] = [];

  xYAmountDistribution.forEach((binAndAmount) => {
    xAmountDistribution.push(binAndAmount.xAmountBpsOfTotal);
    yAmountDistribution.push(binAndAmount.yAmountBpsOfTotal);
    binIds.push(binAndAmount.binId);

    if (currentBinId && binAndAmount.binId !== currentBinId + 1) {
      throw new Error("Discontinuous Bin ID");
    } else {
      currentBinId = binAndAmount.binId;
    }
  });

  return {
    lowerBinId: xYAmountDistribution[0].binId,
    upperBinId: xYAmountDistribution[xYAmountDistribution.length - 1].binId,
    xAmountDistribution,
    yAmountDistribution,
    binIds,
  };
}
