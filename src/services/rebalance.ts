import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
} from "@solana-program/token-2022";
import {
  AccountMeta,
  AccountRole,
  Address,
  address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import {
  BIN_ARRAY_BITMAP_FEE,
  BIN_ARRAY_FEE,
  DEFAULT_ADDRESS,
  DEFAULT_BIN_PER_POSITION,
  MAX_RESIZE_LENGTH,
  NATIVE_MINT,
  POSITION_MAX_LENGTH,
  U64_MAX,
} from "../constants";
import { type DLMM } from "../dlmm";
import {
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
  getRebalanceLiquidityInstruction,
} from "../generated";
import {
  chunkedGetMultipleAccountInfos,
  fetchBinArrayExistence,
} from "../helpers/accounts";
import { isOverflowDefaultBinArrayBitmap } from "../helpers/binArray";
import {
  deriveBinArray,
  deriveEventAuthority,
  derivePlaceHolderAccountMeta,
} from "../helpers/derive";
import {
  getRebalanceBinArrayIndexesAndBitmapCoverage,
  RebalancePosition,
  RebalanceWithDeposit,
  RebalanceWithWithdraw,
  toAmountIntoBins,
} from "../helpers/rebalancePosition";
import {
  BalancedStrategyBuilder,
  RebalanceStrategyBuilder,
} from "../helpers/rebalanceStrategy";
import {
  capSlippagePercentage,
  getSlippageMaxAmount,
  getSlippageMinAmount,
} from "../helpers/slippage";
import {
  getOrCreateATAInstruction,
  unwrapSOLInstruction,
  wrapSOLInstruction,
} from "../helpers/token";
import {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
} from "../helpers/token2022";
import { getBinCount } from "../helpers/utils";
import {
  MEMO_PROGRAM_ID,
  PositionData,
  REBALANCE_POSITION_PADDING,
  RebalanceAddLiquidityParam,
  RebalancePositionBinArrayRentalCostQuote,
  RebalancePositionResponse,
  RebalanceRemoveLiquidityParam,
  ResizeSide,
  ShrinkMode,
  StrategyType,
} from "../types";
import { increasePositionLengthIxs } from "./position";
import { resolveTokenTransferHook } from "./transferHook";

export async function simulateRebalancePositionWithBalancedStrategy(
  dlmm: DLMM,
  positionAddress: Address,
  positionData: PositionData,
  strategy: StrategyType,
  topUpAmountX: bigint,
  topUpAmountY: bigint,
  xWithdrawBps: number,
  yWithdrawBps: number,
) {
  const rebalancePosition = await RebalancePosition.create({
    rpc: dlmm.rpc,
    positionAddress,
    positionData,
    shouldClaimFee:
      positionData.feeOwner === DEFAULT_ADDRESS ||
      positionData.feeOwner === positionData.owner,
    shouldClaimReward: true,
    pairAddress: dlmm.pubkey,
  });

  const rebalanceStrategyBuilder = new BalancedStrategyBuilder(
    rebalancePosition.lbPair.activeId,
    rebalancePosition.lbPair.binStep,
    positionData,
    topUpAmountX,
    topUpAmountY,
    xWithdrawBps,
    yWithdrawBps,
    strategy,
  );

  return simulateRebalancePositionWithStrategy(
    dlmm,
    rebalancePosition,
    rebalanceStrategyBuilder,
  );
}

export async function simulateRebalancePositionWithStrategy(
  dlmm: DLMM,
  rebalancePosition: RebalancePosition,
  rebalanceStrategy: RebalanceStrategyBuilder,
): Promise<
  RebalancePositionResponse & RebalancePositionBinArrayRentalCostQuote
> {
  const { deposits, withdraws } =
    rebalanceStrategy.buildRebalanceStrategyParameters();

  const simulationResult = await rebalancePosition.simulateRebalance(
    dlmm.rpc,
    dlmm.lbPair.binStep,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
    withdraws,
    deposits,
  );

  const binArrayQuoteResult = await quoteBinArrayAccountsRentalCost(
    dlmm,
    simulationResult.depositParams,
    simulationResult.withdrawParams,
    rebalancePosition.lbPair.activeId,
    rebalancePosition.expandedBinRanges,
  );

  return {
    rebalancePosition,
    simulationResult,
    ...binArrayQuoteResult,
  };
}

export async function quoteBinArrayAccountsRentalCost(
  dlmm: DLMM,
  deposits: RebalanceAddLiquidityParam[],
  withdraws: RebalanceRemoveLiquidityParam[],
  activeId: number,
  expandedBinRanges: [number, number][],
): Promise<{
  binArrayExistence: Set<string>;
  binArrayCount: number;
  binArrayCost: number;
  bitmapExtensionCost: number;
}> {
  const { binArrayBitmap, binArrayIndexes } =
    await getRebalanceBinArrayIndexesAndBitmapCoverage(
      deposits,
      withdraws,
      activeId,
      0,
      dlmm.pubkey,
      dlmm.programAddress,
      expandedBinRanges,
    );

  const binArrayPublicKeys = await Promise.all(
    binArrayIndexes.map(async (index) => {
      const [binArrayPubkey] = await deriveBinArray(
        dlmm.pubkey,
        index,
        dlmm.programAddress,
      );
      return binArrayPubkey;
    }),
  );

  const accountPublicKeys = [...binArrayPublicKeys];
  if (binArrayBitmap !== null) {
    accountPublicKeys.push(binArrayBitmap);
  }

  const accounts = await chunkedGetMultipleAccountInfos(
    dlmm.rpc,
    accountPublicKeys,
  );

  const binArrayAccounts = accounts.splice(0, binArrayPublicKeys.length);

  let binArrayCount = 0;
  let bitmapExtensionCost = 0;

  const binArraySet = new Set<string>();

  for (let i = 0; i < binArrayAccounts.length; i++) {
    const binArrayAccount = binArrayAccounts[i];
    const binArrayPubkey = binArrayPublicKeys[i];
    if (!binArrayAccount.exists) {
      binArrayCount++;
    } else {
      binArraySet.add(binArrayPubkey);
    }
  }

  if (binArrayBitmap !== null) {
    const bitmapAccount = accounts.pop();
    if (!bitmapAccount?.exists) {
      bitmapExtensionCost = BIN_ARRAY_BITMAP_FEE;
    }
  }

  return {
    binArrayCost: binArrayCount * BIN_ARRAY_FEE,
    binArrayCount,
    binArrayExistence: binArraySet,
    bitmapExtensionCost,
  };
}

export async function simulateRebalancePosition(
  dlmm: DLMM,
  positionAddress: Address,
  positionData: PositionData,
  shouldClaimFee: boolean,
  shouldClaimReward: boolean,
  deposits: RebalanceWithDeposit[],
  withdraws: RebalanceWithWithdraw[],
): Promise<
  RebalancePositionResponse & RebalancePositionBinArrayRentalCostQuote
> {
  const rebalancePosition = await RebalancePosition.create({
    rpc: dlmm.rpc,
    positionAddress,
    positionData,
    shouldClaimFee,
    shouldClaimReward,
    pairAddress: dlmm.pubkey,
  });

  const simulationResult = await rebalancePosition.simulateRebalance(
    dlmm.rpc,
    dlmm.lbPair.binStep,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
    withdraws,
    deposits,
  );

  const binArrayQuoteResult = await quoteBinArrayAccountsRentalCost(
    dlmm,
    simulationResult.depositParams,
    simulationResult.withdrawParams,
    rebalancePosition.lbPair.activeId,
    rebalancePosition.expandedBinRanges,
  );

  return {
    rebalancePosition,
    simulationResult,
    ...binArrayQuoteResult,
  };
}

export async function rebalancePosition(
  dlmm: DLMM,
  rebalancePositionResponse: RebalancePositionResponse,
  maxActiveBinSlippage: number,
  owner: TransactionSigner,
  rentPayer?: TransactionSigner,
  slippage: number = 100,
) {
  const { rebalancePosition, simulationResult } = rebalancePositionResponse;
  const funder = rentPayer ?? owner;

  const {
    lbPair,
    shouldClaimFee,
    shouldClaimReward,
    address,
    expandedBinRanges,
  } = rebalancePosition;
  const { depositParams, withdrawParams } = simulationResult;

  const activeId = lbPair.activeId;

  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(owner.address, "both", "both");

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const preInstructions: Instruction[] = [];

  // The rebalance can only add MAX_RESIZE_LENGTH bins to the size of the position
  const width = getBinCount(
    rebalancePosition.lowerBinId,
    rebalancePosition.upperBinId,
  );
  const requiredWidth =
    Math.min(width + maxActiveBinSlippage, Number(POSITION_MAX_LENGTH)) -
    Number(MAX_RESIZE_LENGTH);
  if (
    requiredWidth >
    Math.max(rebalancePosition.initialWidth, Number(DEFAULT_BIN_PER_POSITION))
  ) {
    const growPositionIxs = await increasePositionLengthIxs(
      dlmm,
      address,
      ResizeSide.Upper,
      requiredWidth - rebalancePosition.initialWidth,
      funder,
      owner,
      false,
    );
    preInstructions.push(...growPositionIxs.flat());
  }

  const harvestRewardRemainingAccountMetas: AccountMeta[] = [];

  if (shouldClaimReward) {
    for (const [idx, reward] of dlmm.lbPair.rewardInfos.entries()) {
      if (reward.mint !== DEFAULT_ADDRESS) {
        const rewardTokenInfo = dlmm.rewards[idx];
        const rewardTransferHookAccounts = await resolveTokenTransferHook(
          dlmm,
          rewardTokenInfo,
          "fromPool",
          owner.address,
        );
        slices.push({
          accountsType: {
            __kind: "TransferHookMultiReward",
            fields: [idx],
          },
          length: rewardTransferHookAccounts.length,
        });

        transferHookAccounts.push(...rewardTransferHookAccounts);

        const [userTokenRewardAddress] = await findAssociatedTokenPda({
          mint: reward.mint,
          owner: owner.address,
          tokenProgram: rewardTokenInfo.owner,
        });

        preInstructions.push(
          getCreateAssociatedTokenIdempotentInstruction({
            payer: funder,
            ata: userTokenRewardAddress,
            owner: owner.address,
            mint: reward.mint,
            tokenProgram: rewardTokenInfo.owner,
          }),
        );

        const rewardVault: AccountMeta = {
          address: reward.vault,
          role: AccountRole.WRITABLE,
        };

        const userTokenReward: AccountMeta = {
          address: userTokenRewardAddress,
          role: AccountRole.WRITABLE,
        };

        const rewardMint: AccountMeta = {
          address: reward.mint,
          role: AccountRole.READONLY,
        };

        const rewardTokenProgram: AccountMeta = {
          address: rewardTokenInfo.owner,
          role: AccountRole.READONLY,
        };

        harvestRewardRemainingAccountMetas.push(
          rewardVault,
          userTokenReward,
          rewardMint,
          rewardTokenProgram,
        );
      }
    }
  }

  const initBinArrayInstructions: Instruction[] = [];

  const { binArrayBitmap, binArrayIndexes } =
    await getRebalanceBinArrayIndexesAndBitmapCoverage(
      depositParams,
      withdrawParams,
      activeId,
      0,
      dlmm.pubkey,
      dlmm.programAddress,
      expandedBinRanges,
    );

  const {
    binArrayBitmap: windowBinArrayBitmap,
    binArrayIndexes: windowIndexes,
  } = await getRebalanceBinArrayIndexesAndBitmapCoverage(
    depositParams,
    withdrawParams,
    activeId,
    maxActiveBinSlippage,
    dlmm.pubkey,
    dlmm.programAddress,
    expandedBinRanges,
  );

  const requiredBinArrayIndexes = new Set(binArrayIndexes);
  const windowBinArrays = await fetchBinArrayExistence(
    dlmm.rpc,
    dlmm.pubkey,
    dlmm.programAddress,
    windowIndexes,
  );
  const passedBinArrays = windowBinArrays.filter(
    ({ index, exists }) => exists || requiredBinArrayIndexes.has(index),
  );
  const binArrayPublicKeys = passedBinArrays.map(({ address }) => address);

  for (const { index, address, exists } of passedBinArrays) {
    if (!exists) {
      initBinArrayInstructions.push(
        getInitializeBinArrayInstruction(
          {
            binArray: address,
            funder,
            lbPair: dlmm.pubkey,
            index,
          },
          { programAddress: dlmm.programAddress },
        ),
      );
    }
  }

  if (binArrayBitmap !== null) {
    const [bitmapAccount] = await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      binArrayBitmap,
    ]);

    if (!bitmapAccount.exists) {
      const initBitmapExtensionIx =
        getInitializeBinArrayBitmapExtensionInstruction(
          {
            binArrayBitmapExtension: binArrayBitmap,
            funder,
            lbPair: dlmm.pubkey,
          },
          { programAddress: dlmm.programAddress },
        );
      preInstructions.push(initBitmapExtensionIx);
    }
  }

  const passedBinArrayBitmap = passedBinArrays.some(({ index }) =>
    isOverflowDefaultBinArrayBitmap(index),
  )
    ? windowBinArrayBitmap
    : null;

  const [
    { ataPubKey: userTokenX, ix: createUserTokenXIx },
    { ataPubKey: userTokenY, ix: createUserTokenYIx },
  ] = await Promise.all([
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenX.publicKey,
      owner.address,
      dlmm.tokenX.owner,
      funder,
    ),
    getOrCreateATAInstruction(
      dlmm.rpc,
      dlmm.tokenY.publicKey,
      owner.address,
      dlmm.tokenY.owner,
      funder,
    ),
  ]);
  createUserTokenXIx && preInstructions.push(createUserTokenXIx);
  createUserTokenYIx && preInstructions.push(createUserTokenYIx);

  slippage = capSlippagePercentage(slippage);

  const maxDepositXAmount = getSlippageMaxAmount(
    calculateTransferFeeIncludedAmount(
      simulationResult.actualAmountXDeposited,
      dlmm.tokenX.mint,
      dlmm.clock.epoch,
    ).amount,
    slippage,
  );

  const maxDepositYAmount = getSlippageMaxAmount(
    calculateTransferFeeIncludedAmount(
      simulationResult.actualAmountYDeposited,
      dlmm.tokenY.mint,
      dlmm.clock.epoch,
    ).amount,
    slippage,
  );

  const minWithdrawXAmount = getSlippageMinAmount(
    calculateTransferFeeExcludedAmount(
      simulationResult.actualAmountXWithdrawn,
      dlmm.tokenX.mint,
      dlmm.clock.epoch,
    ).amount,
    slippage,
  );

  const minWithdrawYAmount = getSlippageMinAmount(
    calculateTransferFeeExcludedAmount(
      simulationResult.actualAmountYWithdrawn,
      dlmm.tokenY.mint,
      dlmm.clock.epoch,
    ).amount,
    slippage,
  );

  const postInstructions: Array<Instruction> = [];

  // Add wrapSOL instructions if tokenX or tokenY is NATIVE_MINT
  if (
    dlmm.tokenX.publicKey === NATIVE_MINT &&
    simulationResult.actualAmountXDeposited > 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const withdrawnAmountX =
      simulationResult.amountXDeposited -
      simulationResult.actualAmountXDeposited;
    const wrapSOLIx = wrapSOLInstruction(
      owner,
      userTokenX,
      maxDepositXAmount === U64_MAX
        ? calculateTransferFeeIncludedAmount(
            depositParams.reduce((total, add) => {
              const negate = (flag: number, value: number | bigint) =>
                add.bitFlag & flag ? -BigInt(value) : BigInt(value);
              return toAmountIntoBins(
                activeId - maxActiveBinSlippage,
                add.minDeltaId,
                add.maxDeltaId,
                negate(0b100, add.deltaX),
                negate(0b1000, add.deltaY),
                negate(0b1, add.x0),
                negate(0b10, add.y0),
                dlmm.lbPair.binStep,
                add.favorXInActiveId,
              ).reduce((sum, bin) => sum + bin.amountX, total);
            }, 0n) - withdrawnAmountX,
            dlmm.tokenX.mint,
            dlmm.clock.epoch,
          ).amount
        : maxDepositXAmount,
    );
    preInstructions.push(...wrapSOLIx);
  }

  if (
    dlmm.tokenY.publicKey === NATIVE_MINT &&
    simulationResult.actualAmountYDeposited > 0n &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const wrapSOLIx = wrapSOLInstruction(
      owner,
      userTokenY,
      maxDepositYAmount === U64_MAX
        ? simulationResult.actualAmountYDeposited
        : maxDepositYAmount,
    );
    preInstructions.push(...wrapSOLIx);
  }

  // Add unwrapSOL instructions if tokenX or tokenY is NATIVE_MINT
  if (
    (dlmm.tokenX.publicKey === NATIVE_MINT ||
      dlmm.tokenY.publicKey === NATIVE_MINT) &&
    !dlmm.opt?.skipSolWrappingOperation
  ) {
    const closeWrappedSOLIx = await unwrapSOLInstruction(owner);
    closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
  }

  const rebalanceLiquidityIx = getRebalanceLiquidityInstruction(
    {
      lbPair: dlmm.pubkey,
      binArrayBitmapExtension: passedBinArrayBitmap,
      position: address,
      owner,
      userTokenX,
      userTokenY,
      reserveX: dlmm.lbPair.reserveX,
      reserveY: dlmm.lbPair.reserveY,
      tokenXMint: dlmm.tokenX.publicKey,
      tokenYMint: dlmm.tokenY.publicKey,
      tokenXProgram: dlmm.tokenX.owner,
      tokenYProgram: dlmm.tokenY.owner,
      memoProgram: MEMO_PROGRAM_ID,
      rentPayer: funder,
      eventAuthority,
      program: dlmm.programAddress,
      params: {
        adds: depositParams,
        removes: withdrawParams,
        activeId,
        shouldClaimFee,
        shouldClaimReward,
        maxActiveBinSlippage,
        maxDepositXAmount,
        maxDepositYAmount,
        minWithdrawXAmount,
        minWithdrawYAmount,
        shrinkMode: ShrinkMode.ShrinkBoth,
        padding: REBALANCE_POSITION_PADDING,
      },
      remainingAccountsInfo: {
        slices,
      },
    },
    { programAddress: dlmm.programAddress },
  );

  const instruction = {
    ...rebalanceLiquidityIx,
    accounts: [
      ...rebalanceLiquidityIx.accounts,
      ...transferHookAccounts,
      ...binArrayPublicKeys.map((binArrayPubkey) => {
        return {
          address: binArrayPubkey,
          role: AccountRole.WRITABLE,
        };
      }),
      ...(harvestRewardRemainingAccountMetas.length > 0
        ? [
            derivePlaceHolderAccountMeta(dlmm.programAddress),
            ...harvestRewardRemainingAccountMetas,
          ]
        : []),
    ],
  };

  const rebalancePositionInstruction = [
    ...preInstructions,
    instruction,
    ...postInstructions,
  ];

  return {
    initBinArrayInstructions,
    rebalancePositionInstruction,
  };
}
