import {
  findAssociatedTokenPda,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  AccountRole,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { NATIVE_MINT, U64_MAX } from "../constants";
import { DLMM } from "../dlmm";
import {
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
  getRebalanceLiquidityInstruction,
} from "../generated";
import { LiquidityStrategyParameters } from "../math/liquidityStrategy";
import {
  REBALANCE_POSITION_PADDING,
  RebalanceAddLiquidityParam,
  ShrinkMode,
  StrategyParameters,
} from "../types";
import { fetchBinArrayExistence } from "./accounts";
import {
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "./binArray";
import { deriveEventAuthority, derivePlaceHolderAccountMeta } from "./derive";
import { chunkBinRange, getBinArrayIndexesCoverage } from "./position";
import {
  buildBitFlagAndNegateStrategyParameters,
  toAmountIntoBins,
} from "./rebalancePosition";
import { getSlippageMaxAmount } from "./slippage";
import { wrapSOLInstruction } from "./token";
import { calculateTransferFeeIncludedAmount } from "./token2022";

/** Zeroes the parameters of a side that the range from `minDeltaId` to `maxDeltaId` does not reach. */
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
  singleChunkShrinkMode: ShrinkMode = ShrinkMode.NoShrinkRight,
) {
  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(owner.address, "toPool", "toPool");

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

  const windowBinArrays = new Map(
    (
      await fetchBinArrayExistence(
        dlmm.rpc,
        dlmm.pubkey,
        dlmm.programAddress,
        getBinArrayIndexesCoverage(
          positionMinBinId - maxActiveBinSlippage,
          positionMaxBinId + maxActiveBinSlippage,
        ),
      )
    ).map((binArray) => [binArray.index, binArray]),
  );

  for (let i = 0; i < chunkedBinRange.length; i++) {
    const chunkMinBinId = chunkedBinRange[i].lowerBinId;
    const chunkMaxBinId = chunkedBinRange[i].upperBinId;

    const initBinArrayIxs: Instruction[] = [];
    const initBitmapIxs: Instruction[] = [];

    const binArrayIndexes = getBinArrayIndexesCoverage(
      chunkMinBinId,
      chunkMaxBinId,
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
      chunkMinBinId - maxActiveBinSlippage,
      chunkMaxBinId + maxActiveBinSlippage,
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
      if (chunkedBinRange.length === 1) {
        shrinkMode = singleChunkShrinkMode;
      } else if (i == 0) {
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
