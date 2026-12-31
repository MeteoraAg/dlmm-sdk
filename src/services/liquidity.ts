import {
  Address,
  address,
  assertAccountExists,
  containsBytes,
  fetchEncodedAccount,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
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
import type { DLMM } from "../dlmm";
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
import { binIdToBinArrayIndex } from "../helpers/binArray";
import { deriveBinArray } from "../helpers/derive";
import {
  chunkBinIds,
  chunkBinRange,
  getBinArrayAccountMetasCoverage,
  getBinArrayIndexesCoverage,
} from "../helpers/position";
import { type IPosition, wrapPosition } from "../helpers/positionWrapper";
import { getAndCapMaxActiveBinSlippage } from "../helpers/slippage";
import { unwrapSOLInstruction, wrapSOLInstruction } from "../helpers/token";
import {
  chunks,
  getBinCount,
  getPositionCountByBinCount,
} from "../helpers/utils";
import {
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
} from "../math/liquidityStrategy";
import { getQPriceFromId } from "../math/price";
import { toStrategyParameters } from "../math/strategy";
import { toWeightDistribution } from "../math/weight";
import { SYSVAR_RENT_ADDRESS } from "../sysvars";
import {
  BinAndAmount,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse2,
  MEMO_PROGRAM_ID,
  ResizeSide,
  ShrinkMode,
  StrategyParameters,
  TAddLiquidityParams,
  TAddLiquidityParamsByStrategy,
  TInitializePositionAndAddLiquidityParams,
  TInitializePositionAndAddLiquidityParamsByStrategy,
} from "../types";
import { createBinArraysIfNeeded, getBins } from "./bins";
import { chunkDepositWithRebalanceEndpoint } from "./chunkDeposit";
import {
  createAtaIdempotent,
  getBitmapExtension,
  getEventAccounts,
  getIdempotentUserTokens,
  getTokenAccounts,
  prepareUserTokens,
  withRemainingAccounts,
} from "./common";
import { decreasePositionLength, increasePositionLengthIxs } from "./position";
import { getRewardTransferHookAccounts } from "./transferHook";

export interface RemoveLiquidityParams {
  user: TransactionSigner;
  position: Address;
  fromBinId: number;
  toBinId: number;
  bps: number;
  shouldClaimAndClose?: boolean;
  skipUnwrapSOL?: boolean;
}

// Growing below moves the bins of the position, so its compute limits how many instructions fit with and without a deposit
const MAX_GROW_BELOW_IXS_WITH_DEPOSIT = 4;
const MAX_GROW_BELOW_IXS = 9;

function getMaxActiveBinSlippage(dlmm: DLMM, slippage?: number) {
  return getAndCapMaxActiveBinSlippage(
    slippage,
    dlmm.lbPair.binStep,
    MAX_ACTIVE_BIN_SLIPPAGE,
  );
}

function getStrategyDepositParameters(
  dlmm: DLMM,
  totalXAmount: bigint,
  totalYAmount: bigint,
  { minBinId, maxBinId, singleSidedX, strategyType }: StrategyParameters,
) {
  const { activeId, binStep } = dlmm.lbPair;
  return buildLiquidityStrategyParameters(
    totalXAmount,
    totalYAmount,
    minBinId - activeId,
    maxBinId - activeId,
    binStep,
    singleSidedX ?? false,
    activeId,
    getLiquidityStrategyParameterBuilder(strategyType),
  );
}

async function initializePosition(
  dlmm: DLMM,
  {
    position,
    owner,
    payer,
    lowerBinId,
    width,
  }: {
    position: TransactionSigner;
    owner: TransactionSigner;
    payer: TransactionSigner;
    lowerBinId: number;
    width: number;
  },
): Promise<Instruction> {
  return getInitializePositionInstruction(
    {
      position,
      lbPair: dlmm.pubkey,
      owner,
      payer,
      rent: SYSVAR_RENT_ADDRESS,
      ...(await getEventAccounts(dlmm)),
      lowerBinId,
      width,
    },
    { programAddress: dlmm.programAddress },
  );
}

/** Closes the wrapped SOL account, if the pair has a SOL side. */
async function getUnwrapSolInstructions(
  dlmm: DLMM,
  user: TransactionSigner,
): Promise<Instruction[]> {
  const hasSol = [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(
    NATIVE_MINT,
  );
  if (!hasSol || dlmm.opt?.skipSolWrappingOperation) return [];
  return [await unwrapSOLInstruction(user)];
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
  const maxActiveBinSlippage = getMaxActiveBinSlippage(
    dlmm,
    slippagePercentage,
  );

  const { minBinId, maxBinId } = strategy;

  const binCount = getBinCount(minBinId, maxBinId);

  const cluster = dlmm.opt?.cluster;
  if (!altAddress && cluster && cluster !== "localhost") {
    altAddress = address(ALT_ADDRESS[cluster]);
  }

  // 525 or 343 bins fit the transaction limit, in the worst case of SOL and a Token 2022 mint with a one-account hook
  const maxResizeIxAllowed = altAddress ? 5 : 3;

  const maxBinPerParallelizedPosition =
    Number(DEFAULT_BIN_PER_POSITION) +
    Number(MAX_RESIZE_LENGTH) * maxResizeIxAllowed;

  const positionCount = Math.ceil(binCount / maxBinPerParallelizedPosition);

  const positionKeypairs = await positionKeypairGenerator(positionCount);

  const liquidityStrategyParameters = getStrategyDepositParameters(
    dlmm,
    totalXAmount,
    totalYAmount,
    strategy,
  );

  const eventAccounts = await getEventAccounts(dlmm);

  let startBinId = minBinId;

  const response: InitializeMultiplePositionAndAddLiquidityByStrategyResponse2 =
    { instructionsByPositions: [], lookupTableAddress: altAddress };

  for (const position of positionKeypairs) {
    const endBinId = Math.min(
      startBinId + maxBinPerParallelizedPosition - 1,
      maxBinId,
    );

    const finalPositionWidth = endBinId - startBinId + 1;

    const initialPositionWidth = Math.min(
      finalPositionWidth,
      Number(DEFAULT_BIN_PER_POSITION),
    );

    const initPositionIx = getInitializePosition2Instruction(
      {
        position,
        lbPair: dlmm.pubkey,
        owner,
        payer,
        ...eventAccounts,
        lowerBinId: startBinId,
        width: initialPositionWidth,
      },
      { programAddress: dlmm.programAddress },
    );

    const extendPositionIxs: Instruction[] = [];

    let currentEndBinId = startBinId + initialPositionWidth - 1;
    while (currentEndBinId < endBinId) {
      currentEndBinId = Math.min(
        currentEndBinId + Number(MAX_RESIZE_LENGTH),
        endBinId,
      );

      extendPositionIxs.push(
        getIncreasePositionLength2Instruction(
          {
            lbPair: dlmm.pubkey,
            position: position.address,
            funder: payer,
            owner,
            ...eventAccounts,
            minimumUpperBinId: currentEndBinId,
          },
          { programAddress: dlmm.programAddress },
        ),
      );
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

    response.instructionsByPositions.push({
      positionKeypair: position,
      transactionInstructions: addLiquidityIxs.map((instructions) => [
        initPositionIx,
        ...extendPositionIxs,
        ...instructions,
      ]),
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
  const maxActiveBinSlippage = getMaxActiveBinSlippage(
    dlmm,
    slippagePercentage,
  );

  const { minBinId, maxBinId } = strategy;
  const binCount = getBinCount(minBinId, maxBinId);
  const positionCount = getPositionCountByBinCount(binCount);

  const positionKeypairs = await positionKeypairGenerator(positionCount);

  const liquidityStrategyParameters = getStrategyDepositParameters(
    dlmm,
    totalXAmount,
    totalYAmount,
    strategy,
  );

  const instructionsByPositions: InitializeMultiplePositionAndAddLiquidityByStrategyResponse["instructionsByPositions"] =
    [];
  let startBinId = minBinId;

  const { createUserTokenXIx, createUserTokenYIx } =
    await getIdempotentUserTokens(dlmm, owner.address, payer);
  const initializeAtaIxs: Instruction[] = [];
  if (dlmm.tokenX.publicKey !== NATIVE_MINT) {
    initializeAtaIxs.push(createUserTokenXIx);
  }
  if (dlmm.tokenY.publicKey !== NATIVE_MINT) {
    initializeAtaIxs.push(createUserTokenYIx);
  }

  for (const position of positionKeypairs) {
    const endBinId = Math.min(
      startBinId + Number(MAX_BINS_PER_POSITION) - 1,
      maxBinId,
    );

    const binCount = getBinCount(startBinId, endBinId);
    const positionWidth = Math.min(binCount, Number(DEFAULT_BIN_PER_POSITION));

    const initPositionIx = await initializePosition(dlmm, {
      position,
      owner,
      payer,
      lowerBinId: startBinId,
      width: positionWidth,
    });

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

  return { instructionsByPositions };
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

/**
 * The bins to add on each side before the deposit. The first chunk outside the position can only add MAX_RESIZE_LENGTH
 * bins, fewer when the active bin moves, and needs the bin array of each one.
 */
function getGrowthForDeposit(
  dlmm: DLMM,
  position: IPosition,
  chunkRanges: { lowerBinId: number; upperBinId: number }[],
  maxActiveBinSlippage: number,
  maxGrowth: number,
) {
  const lower = position.lowerBinId();
  const upper = position.upperBinId();
  const getGrowth = (gap: number, chunkBins: number) => {
    const excess = chunkBins + maxActiveBinSlippage - Number(MAX_RESIZE_LENGTH);
    return Math.max(gap, 0) + Math.min(Math.max(excess, 0), chunkBins);
  };

  const chunkBelow = chunkRanges.findLast(
    ({ lowerBinId }) => lowerBinId < lower,
  );
  const growBelow = chunkBelow
    ? Math.min(
        getGrowth(
          lower - chunkBelow.upperBinId - 1,
          Math.min(lower, chunkBelow.upperBinId + 1) - chunkBelow.lowerBinId,
        ),
        lower - dlmm.lbPair.parameters.minBinId,
        maxGrowth,
      )
    : 0;

  const chunkAbove = chunkRanges.find(({ upperBinId }) => upperBinId > upper);
  const growAbove = chunkAbove
    ? Math.min(
        getGrowth(
          chunkAbove.lowerBinId - upper - 1,
          chunkAbove.upperBinId - Math.max(upper, chunkAbove.lowerBinId - 1),
        ),
        dlmm.lbPair.parameters.maxBinId - upper,
        maxGrowth - growBelow,
      )
    : 0;

  return { growBelow, growAbove };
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
  const maxActiveBinSlippage = getMaxActiveBinSlippage(dlmm, slippage);

  const { minBinId, maxBinId } = strategy;

  const liquidityStrategyParameters = getStrategyDepositParameters(
    dlmm,
    totalXAmount,
    totalYAmount,
    strategy,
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
    const chunkedBinRange = chunkBinRange(minBinId, maxBinId);
    const chunksBelow = chunkedBinRange.filter(
      ({ lowerBinId }) => lowerBinId < position.lowerBinId(),
    ).length;
    chunkedAddLiquidityIx.unshift(
      ...chunkedAddLiquidityIx.splice(0, chunksBelow).reverse(),
    );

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
    const binsToRemove =
      keepsBins || (extendsBelow && !movesDown)
        ? Math.max(Math.min(emptyBins, excessBins), 0)
        : 0;

    if (keepsBins) {
      const { growBelow, growAbove } = getGrowthForDeposit(
        dlmm,
        position,
        chunkedBinRange,
        maxActiveBinSlippage,
        Number(POSITION_MAX_LENGTH) - position.width() + binsToRemove,
      );
      const getGrowIxs = async (side: ResizeSide, length: number) => {
        const ixs = await increasePositionLengthIxs(
          dlmm,
          positionPubKey,
          side,
          length,
          user,
          user,
          false,
        );
        return ixs.flat();
      };
      const growBelowIxs = await getGrowIxs(ResizeSide.Lower, growBelow);
      const growAboveIxs = await getGrowIxs(ResizeSide.Upper, growAbove);
      if (growBelowIxs.length > MAX_GROW_BELOW_IXS_WITH_DEPOSIT) {
        chunkedAddLiquidityIx.unshift(
          ...chunks(growBelowIxs, MAX_GROW_BELOW_IXS),
        );
        chunkedAddLiquidityIx[0].push(...growAboveIxs);
      } else {
        chunkedAddLiquidityIx[0].unshift(...growBelowIxs, ...growAboveIxs);
      }
    }

    // The position cannot pass POSITION_MAX_LENGTH, so empty bins on the other side are removed before it grows
    if (binsToRemove > 0) {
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

  return chunkedAddLiquidityIx.map((instructions) => ({ instructions }));
}

async function getAddLiquidityByStrategyInstructions(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    strategy,
    user,
    slippage,
  }: TAddLiquidityParamsByStrategy,
): Promise<Instruction[]> {
  const { minBinId, maxBinId } = strategy;
  const maxActiveBinSlippage = getMaxActiveBinSlippage(dlmm, slippage);
  const strategyParameters = toStrategyParameters(strategy);

  const binArrayAccountMetas = await getBinArrayAccountMetasCoverage(
    minBinId,
    maxBinId,
    dlmm.pubkey,
    dlmm.programAddress,
  );
  const createBinArrayIxs = await createBinArraysIfNeeded(
    dlmm,
    getBinArrayIndexesCoverage(minBinId, maxBinId),
    user,
  );
  const {
    userTokens: [userTokenX, userTokenY],
    preInstructions,
    postInstructions,
  } = await prepareUserTokens(dlmm, user, [
    { token: dlmm.tokenX, wrapAmount: totalXAmount },
    { token: dlmm.tokenY, wrapAmount: totalYAmount },
  ]);
  const binArrayBitmapExtension = await getBitmapExtension(
    dlmm,
    minBinId,
    maxBinId,
  );
  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(user.address, "toPool", "toPool");

  const addLiquidityIx = getAddLiquidityByStrategy2Instruction(
    {
      position: positionPubKey,
      lbPair: dlmm.pubkey,
      userTokenX,
      userTokenY,
      ...getTokenAccounts(dlmm),
      binArrayBitmapExtension,
      sender: user,
      ...(await getEventAccounts(dlmm)),
      liquidityParameter: {
        amountX: totalXAmount,
        amountY: totalYAmount,
        activeId: dlmm.lbPair.activeId,
        maxActiveBinSlippage,
        strategyParameters,
      },
      remainingAccountsInfo: { slices },
    },
    { programAddress: dlmm.programAddress },
  );

  return [
    ...createBinArrayIxs,
    ...preInstructions,
    withRemainingAccounts(addLiquidityIx, [
      ...transferHookAccounts,
      ...binArrayAccountMetas,
    ]),
    ...postInstructions,
  ];
}

export async function initializePositionAndAddLiquidityByStrategy(
  dlmm: DLMM,
  {
    positionPubKey,
    ...params
  }: TInitializePositionAndAddLiquidityParamsByStrategy,
): Promise<{ instructions: Instruction[] }> {
  const { minBinId, maxBinId } = params.strategy;
  const initializePositionIx = await initializePosition(dlmm, {
    position: positionPubKey,
    owner: params.user,
    payer: params.user,
    lowerBinId: minBinId,
    width: maxBinId - minBinId + 1,
  });
  const addLiquidityInstructions = await getAddLiquidityByStrategyInstructions(
    dlmm,
    { ...params, positionPubKey: positionPubKey.address },
  );

  return {
    instructions: [initializePositionIx, ...addLiquidityInstructions],
  };
}

export async function addLiquidityByStrategy(
  dlmm: DLMM,
  params: TAddLiquidityParamsByStrategy,
): Promise<{
  instructions: Instruction[];
}> {
  return {
    instructions: await getAddLiquidityByStrategyInstructions(dlmm, params),
  };
}

/** `positionRange` picks the two bin arrays that the deposit passes. */
async function getAddLiquidityByWeightTransactions(
  dlmm: DLMM,
  {
    positionPubKey,
    totalXAmount,
    totalYAmount,
    xYAmountDistribution,
    user,
    slippage,
  }: TAddLiquidityParams,
  positionRange: { lowerBinId: number; upperBinId: number },
  initializePositionIxs: Instruction[] = [],
): Promise<
  { instructions: Instruction[] } | { instructions: Instruction[] }[]
> {
  const maxActiveBinSlippage = getMaxActiveBinSlippage(dlmm, slippage);
  const binLiquidityDist = toWeightDistribution(
    totalXAmount,
    totalYAmount,
    xYAmountDistribution,
    dlmm.lbPair.binStep,
  );
  if (binLiquidityDist.length === 0) {
    throw new Error("No liquidity to add");
  }

  const binIds = xYAmountDistribution.map(({ binId }) => binId);
  const binArrayBitmapExtension = await getBitmapExtension(
    dlmm,
    Math.min(...binIds),
    Math.max(...binIds),
  );

  const lowerBinArrayIndex = binIdToBinArrayIndex(positionRange.lowerBinId);
  const [binArrayLower] = await deriveBinArray(
    dlmm.pubkey,
    lowerBinArrayIndex,
    dlmm.programAddress,
  );
  const upperBinArrayIndex = [
    lowerBinArrayIndex + 1n,
    binIdToBinArrayIndex(positionRange.upperBinId),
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
  const {
    userTokens: [userTokenX, userTokenY],
    preInstructions: userTokenIxs,
    postInstructions,
  } = await prepareUserTokens(dlmm, user, [
    { token: dlmm.tokenX, wrapAmount: totalXAmount },
    { token: dlmm.tokenY, wrapAmount: totalYAmount },
  ]);
  const preInstructions = [
    ...initializePositionIxs,
    ...createBinArrayIxs,
    ...userTokenIxs,
  ];

  const accounts = {
    position: positionPubKey,
    lbPair: dlmm.pubkey,
    binArrayLower,
    binArrayUpper,
    binArrayBitmapExtension,
    sender: user,
    ...(await getEventAccounts(dlmm)),
  };
  const liquidityParameter = {
    activeId: dlmm.lbPair.activeId,
    maxActiveBinSlippage,
    binLiquidityDist,
  };

  let addLiquidityIx: Instruction;
  if (totalXAmount === 0n || totalYAmount === 0n) {
    const [amount, reserve, tokenMint, userToken] =
      totalXAmount === 0n
        ? [
            totalYAmount,
            dlmm.lbPair.reserveY,
            dlmm.lbPair.tokenYMint,
            userTokenY,
          ]
        : [
            totalXAmount,
            dlmm.lbPair.reserveX,
            dlmm.lbPair.tokenXMint,
            userTokenX,
          ];
    addLiquidityIx = getAddLiquidityOneSideInstruction(
      {
        ...accounts,
        reserve,
        tokenMint,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
        userToken,
        liquidityParameter: { ...liquidityParameter, amount },
      },
      { programAddress: dlmm.programAddress },
    );
  } else {
    addLiquidityIx = getAddLiquidityByWeightInstruction(
      {
        ...accounts,
        userTokenX,
        userTokenY,
        ...getTokenAccounts(dlmm),
        tokenXProgram: TOKEN_PROGRAM_ADDRESS,
        tokenYProgram: TOKEN_PROGRAM_ADDRESS,
        liquidityParameter: {
          ...liquidityParameter,
          amountX: totalXAmount,
          amountY: totalYAmount,
        },
      },
      { programAddress: dlmm.programAddress },
    );
  }

  if (xYAmountDistribution.length < MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX) {
    return {
      instructions: [...preInstructions, addLiquidityIx, ...postInstructions],
    };
  }

  return [preInstructions, [addLiquidityIx], postInstructions]
    .filter((instructions) => instructions.length > 0)
    .map((instructions) => ({ instructions }));
}

export async function initializePositionAndAddLiquidityByWeight(
  dlmm: DLMM,
  params: TInitializePositionAndAddLiquidityParams,
): Promise<
  { instructions: Instruction[] } | { instructions: Instruction[] }[]
> {
  const { positionPubKey, xYAmountDistribution, user } = params;
  const { lowerBinId, upperBinId } =
    processXYAmountDistribution(xYAmountDistribution);

  if (upperBinId >= lowerBinId + Number(DEFAULT_BIN_PER_POSITION)) {
    throw new Error(
      `Position must be within a range of 1 to ${Number(DEFAULT_BIN_PER_POSITION)} bins.`,
    );
  }

  const initializePositionIx = await initializePosition(dlmm, {
    position: positionPubKey,
    owner: user,
    payer: user,
    lowerBinId,
    width: upperBinId - lowerBinId + 1,
  });

  return getAddLiquidityByWeightTransactions(
    dlmm,
    { ...params, positionPubKey: positionPubKey.address },
    { lowerBinId, upperBinId },
    [initializePositionIx],
  );
}

/** The position, after checking that it holds every bin of the distribution. */
async function fetchPositionForDistribution(
  dlmm: DLMM,
  positionPubKey: Address,
  xYAmountDistribution: BinAndAmount[],
) {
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

  return { positionAccount, binIds };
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
  const maxActiveBinSlippage = getMaxActiveBinSlippage(dlmm, slippage);
  const { binIds } = await fetchPositionForDistribution(
    dlmm,
    positionPubKey,
    xYAmountDistribution,
  );
  const { userTokenX, userTokenY, createUserTokenXIx, createUserTokenYIx } =
    await getIdempotentUserTokens(dlmm, user.address, user);
  const eventAccounts = await getEventAccounts(dlmm);
  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(user.address, "toPool", "toPool");
  const wrapsSol = !dlmm.opt?.skipSolWrappingOperation;

  const chunkedBinRange = chunkBinRange(
    Math.min(...binIds),
    Math.max(...binIds),
    binPerChunk,
  );
  const transactions: { instructions: Instruction[] }[] = [];
  const remainingXYAmountDistribution = [...xYAmountDistribution];

  for (const { lowerBinId, upperBinId } of chunkedBinRange) {
    const binArrayAccountMetas = await getBinArrayAccountMetasCoverage(
      lowerBinId,
      upperBinId,
      dlmm.pubkey,
      dlmm.programAddress,
    );
    const binArrayBitmapExtension = await getBitmapExtension(
      dlmm,
      lowerBinId,
      upperBinId,
    );

    const binCount = upperBinId - lowerBinId + 1;
    const chunkedXYAmountDistribution = remainingXYAmountDistribution.splice(
      0,
      binCount,
    );

    const chunkedQuoteDistribution: { binId: number; yValue: bigint }[] = [];

    let totalChunkedXAmount = 0n;
    let totalChunkedYAmount = 0n;
    let totalYValue = 0n;

    for (const distribution of chunkedXYAmountDistribution) {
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
        const weight = (yValue * 65_535n) / totalYValue;
        return {
          binId,
          weight: Number(weight),
        };
      })
      .filter(({ weight }) => weight > 0);

    if (chunkedBinLiquidityDistribution.length === 0) continue;

    const createBinArrayIxs = await createBinArraysIfNeeded(
      dlmm,
      getBinArrayIndexesCoverage(lowerBinId, upperBinId),
      user,
    );
    const preInstructions = [
      createUserTokenXIx,
      createUserTokenYIx,
      ...createBinArrayIxs,
    ];
    if (
      wrapsSol &&
      dlmm.tokenX.publicKey === NATIVE_MINT &&
      totalChunkedXAmount !== 0n
    ) {
      preInstructions.push(
        ...wrapSOLInstruction(user, userTokenX, totalChunkedXAmount),
      );
    }
    if (
      wrapsSol &&
      dlmm.tokenY.publicKey === NATIVE_MINT &&
      totalChunkedYAmount !== 0n
    ) {
      preInstructions.push(
        ...wrapSOLInstruction(user, userTokenY, totalChunkedYAmount),
      );
    }

    const addLiquidityIx = getAddLiquidityByWeight2Instruction(
      {
        position: positionPubKey,
        lbPair: dlmm.pubkey,
        userTokenX,
        userTokenY,
        ...getTokenAccounts(dlmm),
        sender: user,
        binArrayBitmapExtension,
        ...eventAccounts,
        liquidityParameter: {
          amountX: totalChunkedXAmount,
          amountY: totalChunkedYAmount,
          activeId,
          maxActiveBinSlippage,
          binLiquidityDist: chunkedBinLiquidityDistribution,
        },
        remainingAccountsInfo: { slices },
      },
      { programAddress: dlmm.programAddress },
    );

    transactions.push({
      instructions: [
        ...preInstructions,
        withRemainingAccounts(addLiquidityIx, [
          ...transferHookAccounts,
          ...binArrayAccountMetas,
        ]),
        ...(await getUnwrapSolInstructions(dlmm, user)),
      ],
    });
  }

  if (transactions.length === 0) {
    throw new Error("No liquidity to add");
  }

  return transactions;
}

export async function addLiquidityByWeight(
  dlmm: DLMM,
  params: TAddLiquidityParams,
): Promise<
  { instructions: Instruction[] } | { instructions: Instruction[] }[]
> {
  const { positionAccount } = await fetchPositionForDistribution(
    dlmm,
    params.positionPubKey,
    params.xYAmountDistribution,
  );
  return getAddLiquidityByWeightTransactions(dlmm, params, positionAccount);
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

  const binIdsWithLiquidity = binDataWithBinId.filter(
    (bin) => bin.share !== 0n,
  );

  const binIdsWithLiquidityOrFees = binDataWithBinId.filter(
    (bin) => bin.share !== 0n || bin.hasFeesOrRewards,
  );

  const hasLiquidity = binIdsWithLiquidity.length > 0;
  if (!hasLiquidity && !shouldClaimAndClose) {
    throw new Error("No liquidity to remove");
  }

  const activeBins = shouldClaimAndClose
    ? binIdsWithLiquidityOrFees
    : binIdsWithLiquidity;

  const eventAccounts = await getEventAccounts(dlmm);

  const closePositionIx = getClosePositionIfEmptyInstruction(
    {
      rentReceiver: owner,
      position,
      sender: user,
      ...eventAccounts,
    },
    { programAddress: dlmm.programAddress },
  );

  // The bin arrays of a position that never had liquidity may not exist
  if (activeBins.length === 0) {
    return [{ instructions: [closePositionIx] }];
  }

  const walletToReceiveFee = feeOwner === DEFAULT_ADDRESS ? owner : feeOwner;

  const [ownerTokens, feeOwnerTokens] = await Promise.all([
    getIdempotentUserTokens(dlmm, owner, user),
    getIdempotentUserTokens(dlmm, walletToReceiveFee, user),
  ]);

  const [
    { slices, accounts: transferHookAccounts },
    { slices: feeSlices, accounts: feeTransferHookAccounts },
  ] = await Promise.all([
    dlmm.getTransferHookAccounts(owner, "fromPool", "fromPool"),
    dlmm.getTransferHookAccounts(walletToReceiveFee, "fromPool", "fromPool"),
  ]);

  // The bin arrays of empty bins may not exist
  const chunkedBinRange = chunkBinIds(
    activeBins
      .map(({ binId }) => binId)
      .filter((binId) => binId >= fromBinId && binId <= toBinId),
  );
  const groupedInstructions: Instruction[][] = [];

  for (const { lowerBinId, upperBinId } of chunkedBinRange) {
    const binArrayAccountMetas = await getBinArrayAccountMetasCoverage(
      lowerBinId,
      upperBinId,
      dlmm.pubkey,
      dlmm.programAddress,
    );

    const preInstructions: Instruction[] = [];
    const postInstructions: Instruction[] = [];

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
          userTokenX: feeOwnerTokens.userTokenX,
          userTokenY: feeOwnerTokens.userTokenY,
          tokenProgramX: dlmm.tokenX.owner,
          tokenProgramY: dlmm.tokenY.owner,
          memoProgram: MEMO_PROGRAM_ID,
          ...eventAccounts,
          minBinId: lowerBinId,
          maxBinId: upperBinId,
          remainingAccountsInfo: { slices: feeSlices },
        },
        { programAddress: dlmm.programAddress },
      );

      preInstructions.push(
        feeOwnerTokens.createUserTokenXIx,
        feeOwnerTokens.createUserTokenYIx,
      );
      postInstructions.push(
        withRemainingAccounts(claimSwapFeeIx, [
          ...feeTransferHookAccounts,
          ...binArrayAccountMetas,
        ]),
      );

      for (let i = 0; i < 2; i++) {
        const rewardInfo = dlmm.lbPair.rewardInfos[i];
        const reward = dlmm.rewards[i];
        if (!reward || rewardInfo.mint === DEFAULT_ADDRESS) continue;

        const { ata: userRewardAccount, instruction: createUserRewardIx } =
          await createAtaIdempotent(user, owner, rewardInfo.mint, reward.owner);
        preInstructions.push(createUserRewardIx);

        const { slices, accounts: transferHookAccounts } =
          await getRewardTransferHookAccounts(dlmm, i, owner);

        const claimRewardIx = getClaimReward2Instruction(
          {
            lbPair: dlmm.pubkey,
            sender: user,
            position,
            rewardVault: rewardInfo.vault,
            rewardMint: rewardInfo.mint,
            tokenProgram: reward.owner,
            userTokenAccount: userRewardAccount,
            memoProgram: MEMO_PROGRAM_ID,
            ...eventAccounts,
            rewardIndex: BigInt(i),
            minBinId: lowerBinId,
            maxBinId: upperBinId,
            remainingAccountsInfo: { slices },
          },
          { programAddress: dlmm.programAddress },
        );

        postInstructions.push(
          withRemainingAccounts(claimRewardIx, [
            ...transferHookAccounts,
            ...binArrayAccountMetas,
          ]),
        );
      }

      postInstructions.push(closePositionIx);
    }

    if (user.address === owner && !skipUnwrapSOL) {
      postInstructions.push(...(await getUnwrapSolInstructions(dlmm, user)));
    }

    preInstructions.push(
      ownerTokens.createUserTokenXIx,
      ownerTokens.createUserTokenYIx,
    );

    const binArrayBitmapExtension = await getBitmapExtension(
      dlmm,
      lowerBinId,
      upperBinId,
    );

    const instructions = [...preInstructions];

    if (hasLiquidity) {
      const removeLiquidityIx = getRemoveLiquidityByRange2Instruction(
        {
          position,
          lbPair,
          userTokenX: ownerTokens.userTokenX,
          userTokenY: ownerTokens.userTokenY,
          ...getTokenAccounts(dlmm),
          binArrayBitmapExtension,
          sender: user,
          memoProgram: MEMO_PROGRAM_ID,
          ...eventAccounts,
          fromBinId: lowerBinId,
          toBinId: upperBinId,
          bpsToRemove: bps,
          remainingAccountsInfo: { slices },
        },
        { programAddress: dlmm.programAddress },
      );

      instructions.push(
        withRemainingAccounts(removeLiquidityIx, [
          ...transferHookAccounts,
          ...binArrayAccountMetas,
        ]),
      );
    }

    instructions.push(...postInstructions);

    groupedInstructions.push(instructions);
  }

  return groupedInstructions.map((instructions) => ({ instructions }));
}

export function processXYAmountDistribution(
  xYAmountDistribution: BinAndAmount[],
) {
  let currentBinId: number | null = null;
  const binIds: number[] = [];

  for (const { binId } of xYAmountDistribution) {
    if (currentBinId !== null && binId !== currentBinId + 1) {
      throw new Error("Discontinuous Bin ID");
    }
    currentBinId = binId;
    binIds.push(binId);
  }

  return {
    lowerBinId: xYAmountDistribution[0].binId,
    upperBinId: xYAmountDistribution[xYAmountDistribution.length - 1].binId,
    binIds,
  };
}
