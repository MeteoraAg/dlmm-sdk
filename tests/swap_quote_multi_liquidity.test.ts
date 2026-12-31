import {
  generateKeyPairSigner,
  lamports,
  none,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { randomInt } from "crypto";
import type { LiteSVM } from "litesvm";
import { DLMM } from "../src/dlmm";
import {
  CollectFeeMode,
  ConcreteFunctionType,
  LBCLMM_PROGRAM_IDS,
} from "../src/constants";
import {
  binIdToBinArrayIndex,
  deriveBinArray,
  deriveEventAuthority,
  deriveLbPairWithPresetParamWithIndexKey,
  deriveOracle,
  derivePresetParameterWithIndex,
  deriveReserve,
  getBinArrayLowerUpperBinId,
  getBinIdIndexInBinArray,
} from "../src/helpers";
import { Bin, StrategyType } from "../src/types";
import {
  fetchBinArray,
  getInitializeLbPair2Instruction,
  getInitializePresetParameterInstruction,
} from "../src/generated";
import { createWhitelistOperator, OperatorPermission } from "./helper";
import {
  advanceTimeBy,
  createAndFundWallet,
  createMint,
  createSvmRpc,
  getBalance,
  getOrCreateAssociatedTokenAccount,
  initializeSVM,
  LAMPORTS_PER_SOL,
  LOCAL_ADMIN_KEYPAIR,
  mintTo,
  sendTransaction,
} from "./helpers";

const adminKeypair = LOCAL_ADMIN_KEYPAIR;

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;
let operatorKeypair: KeyPairSigner;

const tokenXDecimal = 9;
const tokenYDecimal = 9;

const opt = { cluster: "localhost" as const };

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];

let tokenX: Address;
let tokenY: Address;
let userTokenX: Address;
let userTokenY: Address;
let operatorPda: Address;
let activeBin: Bin;

async function sendAndExpectSwapDeltas(
  swapTransaction: { instructions: Parameters<typeof sendTransaction>[1] },
  expectedInAmount: bigint,
  expectedOutAmount: bigint,
) {
  const [userXBefore, userYBefore] = [
    getBalance(svm, userTokenX),
    getBalance(svm, userTokenY),
  ];

  await sendTransaction(svm, swapTransaction.instructions, adminKeypair);

  const [userXAfter, userYAfter] = [
    getBalance(svm, userTokenX),
    getBalance(svm, userTokenY),
  ];

  const userXDelta = userXBefore - userXAfter;
  const userYDelta = userYAfter - userYBefore;

  expect(userXDelta.toString()).toEqual(expectedInAmount.toString());
  expect(userYDelta.toString()).toEqual(expectedOutAmount.toString());
}

describe("Swap quote multi liquidity", () => {
  let pair: DLMM;
  let pairKey: Address;
  let activeBinId: number;

  // One-time global setup: airdrops, mints, operator account.
  beforeAll(async () => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);

    svm.airdrop(adminKeypair.address, lamports(200n * LAMPORTS_PER_SOL));
    operatorKeypair = await createAndFundWallet(svm);

    const xMintKeypair = await generateKeyPairSigner();
    const yMintKeypair = await generateKeyPairSigner();

    tokenX = await createMint(svm, adminKeypair, tokenXDecimal, xMintKeypair);
    tokenY = await createMint(svm, adminKeypair, tokenYDecimal, yMintKeypair);

    userTokenX = await getOrCreateAssociatedTokenAccount(
      svm,
      adminKeypair,
      tokenX,
      adminKeypair.address,
    );
    userTokenY = await getOrCreateAssociatedTokenAccount(
      svm,
      adminKeypair,
      tokenY,
      adminKeypair.address,
    );

    await mintTo(
      svm,
      adminKeypair,
      tokenX,
      adminKeypair,
      adminKeypair.address,
      BigInt(1_000_000_000) * BigInt(10 ** tokenXDecimal),
    );
    await mintTo(
      svm,
      adminKeypair,
      tokenY,
      adminKeypair,
      adminKeypair.address,
      BigInt(1_000_000_000) * BigInt(10 ** tokenYDecimal),
    );

    operatorPda = await createWhitelistOperator(
      svm,
      adminKeypair,
      operatorKeypair.address,
      [OperatorPermission.InitializePresetParameter],
      programAddress,
    );
  });

  beforeEach(async () => {
    const firstLimitOrderKeypair = await generateKeyPairSigner();
    const secondLimitOrderKeypair = await generateKeyPairSigner();
    const positionKeypair = await generateKeyPairSigner();

    // Create a new pair
    const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc, opt);
    const idx = presetParameter2.length + randomInt(10_000);

    const [presetParameter] = await derivePresetParameterWithIndex(
      idx,
      programAddress,
    );

    const initPresetParamIx = getInitializePresetParameterInstruction(
      {
        presetParameter,
        signer: operatorKeypair,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        operator: operatorPda,
        payer: operatorKeypair,
        ix: {
          index: idx,
          binStep: 10,
          baseFactor: 10_000,
          concreteFunctionType: ConcreteFunctionType.LimitOrder,
          filterPeriod: 30,
          decayPeriod: 600,
          reductionFactor: 5_000,
          variableFeeControl: 40_000,
          protocolShare: 0,
          maxVolatilityAccumulator: 350_000,
          baseFeePowerFactor: 1,
          collectFeeMode: Number(CollectFeeMode.InputOnly),
        },
      },
      { programAddress },
    );

    await sendTransaction(svm, [initPresetParamIx], operatorKeypair);

    const activeId = 0;

    [pairKey] = await deriveLbPairWithPresetParamWithIndexKey(
      presetParameter,
      tokenX,
      tokenY,
      programAddress,
    );

    const [reserveX] = await deriveReserve(tokenX, pairKey, programAddress);
    const [reserveY] = await deriveReserve(tokenY, pairKey, programAddress);
    const [oracle] = await deriveOracle(pairKey, programAddress);
    const [eventAuthority] = await deriveEventAuthority(programAddress);

    const createLbPairIx = getInitializeLbPair2Instruction(
      {
        funder: adminKeypair,
        lbPair: pairKey,
        reserveX,
        reserveY,
        tokenMintX: tokenX,
        tokenMintY: tokenY,
        tokenBadgeX: programAddress,
        tokenBadgeY: programAddress,
        tokenProgramX: TOKEN_PROGRAM_ADDRESS,
        tokenProgramY: TOKEN_PROGRAM_ADDRESS,
        oracle,
        presetParameter,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        eventAuthority,
        program: programAddress,
        params: {
          activeId,
          padding: new Uint8Array(96),
        },
      },
      { programAddress },
    );

    await sendTransaction(svm, [createLbPairIx], adminKeypair);

    pair = await DLMM.create(rpc, pairKey, opt);
    activeBinId = pair.lbPair.activeId;

    // Place limit order single bin
    const firstLimitOrderAmount = 10n * BigInt(10 ** tokenYDecimal);

    const placeFirstLimitOrderTx = await pair.placeLimitOrder({
      owner: adminKeypair.address,
      sender: adminKeypair,
      payer: adminKeypair,
      limitOrder: firstLimitOrderKeypair,
      params: {
        isAskSide: false,
        relativeBin: none(),
        bins: [{ id: activeBinId, amount: firstLimitOrderAmount }],
      },
    });

    await sendTransaction(
      svm,
      placeFirstLimitOrderTx.instructions,
      adminKeypair,
    );

    // Partial fill single bin
    await pair.refetchStates();

    const partialFillAmount = 2n * BigInt(10 ** tokenXDecimal);
    const binArraysForFill = await pair.getBinArrayForSwap(true);

    const fillQuote = pair.swapQuote(
      partialFillAmount,
      true,
      0,
      binArraysForFill,
      true,
    );

    const partialFillTx = await pair.swap({
      inToken: pair.tokenX.mint.address,
      outToken: pair.tokenY.mint.address,
      inAmount: fillQuote.consumedInAmount,
      minOutAmount: fillQuote.minOutAmount,
      lbPair: pair.pubkey,
      user: adminKeypair,
      binArraysPubkey: binArraysForFill.map((b) => b.publicKey),
    });

    await sendTransaction(svm, partialFillTx.instructions, adminKeypair);

    // Deposit single side token to the single bin
    await pair.refetchStates();

    const singleSideDepositAmount = 5n * BigInt(10 ** tokenYDecimal);

    const initPositionTx =
      await pair.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: positionKeypair,
        totalXAmount: 0n,
        totalYAmount: singleSideDepositAmount,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: activeBinId,
          maxBinId: activeBinId,
        },
        user: adminKeypair,
        slippage: 0,
      });

    await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

    // Place limit order single bin
    await pair.refetchStates();

    const secondLimitOrderAmount = 7n * BigInt(10 ** tokenYDecimal);

    const placeSecondLimitOrderTx = await pair.placeLimitOrder({
      owner: adminKeypair.address,
      sender: adminKeypair,
      payer: adminKeypair,
      limitOrder: secondLimitOrderKeypair,
      params: {
        isAskSide: false,
        relativeBin: none(),
        bins: [{ id: activeBinId, amount: secondLimitOrderAmount }],
      },
    });

    await sendTransaction(
      svm,
      placeSecondLimitOrderTx.instructions,
      adminKeypair,
    );

    await pair.refetchStates();

    const activeBinArrayIdx = binIdToBinArrayIndex(activeBinId);
    const [activeBinArray] = await deriveBinArray(
      pair.pubkey,
      activeBinArrayIdx,
      programAddress,
    );

    const activeBinArrayState = await fetchBinArray(rpc, activeBinArray);

    const [lowerBinId, upperBinId] =
      getBinArrayLowerUpperBinId(activeBinArrayIdx);

    const binIdx = getBinIdIndexInBinArray(activeBinId, lowerBinId, upperBinId);

    activeBin = activeBinArrayState.data.bins[binIdx];
  });

  it("Swap exact out MM liquidity only", async () => {
    const binArrays = await pair.getBinArrayForSwap(true);

    const quoteResult = await pair.swapQuoteExactOut(
      activeBin.amountY,
      true,
      0,
      binArrays,
    );

    const swapTransaction = await pair.swapExactOut({
      inToken: pair.lbPair.tokenXMint,
      outToken: pair.lbPair.tokenYMint,
      user: adminKeypair,
      outAmount: quoteResult.outAmount,
      maxInAmount: quoteResult.inAmount,
      lbPair: pair.pubkey,
      binArraysPubkey: binArrays.map((b) => b.publicKey),
    });

    await sendAndExpectSwapDeltas(
      swapTransaction,
      quoteResult.inAmount,
      quoteResult.outAmount,
    );
  });

  it("Swap exact out MM + processed limit order liquidity", async () => {
    const binArrays = await pair.getBinArrayForSwap(true);

    const outAmount =
      activeBin.amountY + activeBin.processedOrderRemainingAmount;

    const quoteResult = await pair.swapQuoteExactOut(
      outAmount,
      true,
      0,
      binArrays,
    );

    const swapTransaction = await pair.swapExactOut({
      inToken: pair.lbPair.tokenXMint,
      outToken: pair.lbPair.tokenYMint,
      user: adminKeypair,
      outAmount: quoteResult.outAmount,
      maxInAmount: quoteResult.inAmount,
      lbPair: pair.pubkey,
      binArraysPubkey: binArrays.map((b) => b.publicKey),
    });

    await sendAndExpectSwapDeltas(
      swapTransaction,
      quoteResult.inAmount,
      quoteResult.outAmount,
    );
  });

  it("Swap exact out MM + processed + open limit order liquidity", async () => {
    const binArrays = await pair.getBinArrayForSwap(true);

    const outAmount =
      activeBin.amountY +
      activeBin.processedOrderRemainingAmount +
      activeBin.openOrderAmount;

    console.log("Out amount: ", outAmount.toString());

    const quoteResult = await pair.swapQuoteExactOut(
      outAmount,
      true,
      0,
      binArrays,
    );

    const swapTransaction = await pair.swapExactOut({
      inToken: pair.lbPair.tokenXMint,
      outToken: pair.lbPair.tokenYMint,
      user: adminKeypair,
      outAmount: quoteResult.outAmount,
      maxInAmount: quoteResult.inAmount,
      lbPair: pair.pubkey,
      binArraysPubkey: binArrays.map((b) => b.publicKey),
    });

    await sendAndExpectSwapDeltas(
      swapTransaction,
      quoteResult.inAmount,
      quoteResult.outAmount,
    );
  });

  it("Swap quote uses the cluster clock for the volatility reference", async () => {
    const swapX = async (inAmount: bigint) => {
      await pair.refetchStates();
      const binArrays = await pair.getBinArrayForSwap(true);
      const quote = pair.swapQuote(inAmount, true, 0, binArrays);
      const tx = await pair.swap({
        inToken: pair.tokenX.mint.address,
        outToken: pair.tokenY.mint.address,
        inAmount: quote.consumedInAmount,
        minOutAmount: quote.minOutAmount,
        lbPair: pair.pubkey,
        user: adminKeypair,
        binArraysPubkey: quote.binArraysPubkey,
      });
      return { quote, tx };
    };

    const depositTx = await pair.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: await generateKeyPairSigner(),
      totalXAmount: 0n,
      totalYAmount: 100n * BigInt(10 ** tokenYDecimal),
      strategy: {
        strategyType: StrategyType.Spot,
        minBinId: activeBinId - 10,
        maxBinId: activeBinId - 1,
      },
      user: adminKeypair,
      slippage: 0,
    });
    await sendTransaction(svm, depositTx.instructions, adminKeypair);

    const first = await swapX(40n * BigInt(10 ** tokenXDecimal));
    await sendTransaction(svm, first.tx.instructions, adminKeypair);
    await pair.refetchStates();
    expect(pair.lbPair.activeId).toBeLessThan(activeBinId);

    // Past the preset decay period, so the volatility reference resets.
    advanceTimeBy(svm, 700);

    const second = await swapX(5n * BigInt(10 ** tokenXDecimal));
    await sendAndExpectSwapDeltas(
      second.tx,
      second.quote.consumedInAmount,
      second.quote.outAmount,
    );
  });
});
