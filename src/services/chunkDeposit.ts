import {
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { NATIVE_MINT, U64_MAX } from "../constants";
import type { DLMM } from "../dlmm";
import { getRebalanceLiquidityInstruction } from "../generated";
import { LiquidityStrategyParameters } from "../math/liquidityStrategy";
import {
  REBALANCE_POSITION_PADDING,
  RebalanceAddLiquidityParam,
  ShrinkMode,
  StrategyParameters,
} from "../types";
import {
  chunkedGetMultipleAccountInfos,
  fetchBinArrayExistence,
} from "../helpers/accounts";
import {
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { derivePlaceHolderAccountMeta } from "../helpers/derive";
import { chunkBinRange, getBinArrayIndexesCoverage } from "../helpers/position";
import {
  buildBitFlagAndNegateStrategyParameters,
  toAmountIntoBins,
} from "../helpers/rebalancePosition";
import { getSlippageMaxAmount } from "../helpers/slippage";
import { unwrapSOLInstruction, wrapSOLInstruction } from "../helpers/token";
import { calculateTransferFeeIncludedAmount } from "../helpers/token2022";
import {
  getEventAccounts,
  getIdempotentUserTokens,
  getTokenAccounts,
  initializeBinArrayInstruction,
  initializeBitmapExtensionInstruction,
  toWritable,
  withRemainingAccounts,
} from "./common";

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
  // When `false`, the transactions have to land in order
  isParallel: boolean,
  skipSolWrappingOperation: boolean = false,
  singleChunkShrinkMode: ShrinkMode = ShrinkMode.NoShrinkRight,
) {
  const { slices, accounts: transferHookAccounts } =
    await dlmm.getTransferHookAccounts(owner.address, "toPool", "toPool");

  const { userTokenX, userTokenY, createUserTokenXIx, createUserTokenYIx } =
    await getIdempotentUserTokens(dlmm, owner.address, payer);

  const bitmapPubkey = (
    await deriveBinArrayBitmapExtension(dlmm.pubkey, dlmm.programAddress)
  )[0];

  const eventAccounts = await getEventAccounts(dlmm);
  const favorXInActiveId = strategy.singleSidedX ?? false;

  const chunkedAddLiquidityIx: Instruction[][] = [];
  const chunkedBinRange = chunkBinRange(positionMinBinId, positionMaxBinId);

  const initializedBinArrays = new Set<Address>();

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

  // An extension that only the slippage reaches is passed if it exists
  const hasBitmapExtension =
    [...windowBinArrays.keys()].some(isOverflowDefaultBinArrayBitmap) &&
    (await chunkedGetMultipleAccountInfos(dlmm.rpc, [bitmapPubkey]))[0].exists;

  for (let i = 0; i < chunkedBinRange.length; i++) {
    const chunkMinBinId = chunkedBinRange[i].lowerBinId;
    const chunkMaxBinId = chunkedBinRange[i].upperBinId;

    const initBinArrayIxs: Instruction[] = [];
    const initBitmapIxs: Instruction[] = [];

    const binArrayIndexes = getBinArrayIndexesCoverage(
      chunkMinBinId,
      chunkMaxBinId,
    );

    const overflowDefaultBinArrayBitmap = binArrayIndexes.some(
      isOverflowDefaultBinArrayBitmap,
    );

    if (overflowDefaultBinArrayBitmap) {
      initBitmapIxs.push(
        initializeBitmapExtensionInstruction(dlmm, bitmapPubkey, payer),
      );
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

      const initBinArrayIx = initializeBinArrayInstruction(
        dlmm,
        { address, index },
        payer,
      );

      if (isParallel) {
        initBinArrayIxs.push(initBinArrayIx);
      } else if (!initializedBinArrays.has(address)) {
        initializedBinArrays.add(address);
        initBinArrayIxs.push(initBinArrayIx);
      }
    }

    const passBitmap =
      overflowDefaultBinArrayBitmap ||
      (hasBitmapExtension &&
        passedBinArrays.some(({ index }) =>
          isOverflowDefaultBinArrayBitmap(index),
        ));

    const minDeltaId = chunkMinBinId - dlmm.lbPair.activeId;
    const maxDeltaId = chunkMaxBinId - dlmm.lbPair.activeId;

    const { deltaX, deltaY, x0, y0 } = resetUninvolvedLiquidityParams(
      minDeltaId,
      maxDeltaId,
      favorXInActiveId,
      liquidityStrategyParameters,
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
      favorXInActiveId,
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
      favorXInActiveId,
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
        favorXInActiveId,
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
        binArrayBitmapExtension: passBitmap ? bitmapPubkey : undefined,
        lbPair: dlmm.pubkey,
        position,
        owner,
        userTokenX,
        userTokenY,
        ...getTokenAccounts(dlmm),
        rentPayer: payer,
        ...eventAccounts,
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
        remainingAccountsInfo: { slices },
      },
      { programAddress: dlmm.programAddress },
    );

    const addLiquidityIxs = [...initBitmapIxs, ...initBinArrayIxs];

    if (isParallel) {
      addLiquidityIxs.push(createUserTokenXIx, createUserTokenYIx);
    }

    const solSides = [
      {
        mint: dlmm.tokenX.publicKey,
        userToken: userTokenX,
        createUserTokenIx: createUserTokenXIx,
        wrapAmount:
          maxDepositXAmount === U64_MAX ? maxTotalXAmount : maxDepositXAmount,
      },
      {
        mint: dlmm.tokenY.publicKey,
        userToken: userTokenY,
        createUserTokenIx: createUserTokenYIx,
        wrapAmount:
          maxDepositYAmount === U64_MAX ? totalYAmount : maxDepositYAmount,
      },
    ].filter(({ mint }) => mint === NATIVE_MINT && !skipSolWrappingOperation);

    for (const { userToken, createUserTokenIx, wrapAmount } of solSides) {
      if (!isParallel) {
        addLiquidityIxs.push(createUserTokenIx);
      }
      addLiquidityIxs.push(...wrapSOLInstruction(owner, userToken, wrapAmount));
    }

    addLiquidityIxs.push(
      withRemainingAccounts(rebalanceIx, [
        ...transferHookAccounts,
        ...passedBinArrays.map(({ address }) => toWritable(address)),
        derivePlaceHolderAccountMeta(dlmm.programAddress),
      ]),
    );

    if (solSides.length > 0) {
      addLiquidityIxs.push(await unwrapSOLInstruction(owner));
    }

    chunkedAddLiquidityIx.push(addLiquidityIxs);
  }

  return chunkedAddLiquidityIx;
}
