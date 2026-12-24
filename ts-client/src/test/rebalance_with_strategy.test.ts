import { randomInt } from "crypto";
import {
  assertAccountExists,
  generateKeyPairSigner,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import type { LiteSVM } from "litesvm";
import {
  BASIS_POINT_MAX,
  ConcreteFunctionType,
  LBCLMM_PROGRAM_IDS,
} from "../dlmm/constants";
import IDL from "../dlmm/idl/idl.json";
import {
  deriveLbPairWithPresetParamWithIndexKey,
  derivePresetParameterWithIndex,
  Opt,
} from "../dlmm/helpers";
import { DLMM } from "../dlmm/index";
import { StrategyType } from "../dlmm/types";
import {
  fetchMaybePresetParameter2,
  fetchPositionV2,
  getInitializePresetParameterInstruction,
} from "../generated";
import {
  assertEqRebalanceSimulationWithActualResult,
  assertionWithPercentageTolerance,
  assertionWithTolerance,
  createWhitelistOperator,
  logPositionLiquidities,
  OperatorPermission,
  swap,
} from "./helper";
import {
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

const operatorKeypair = await generateKeyPairSigner();

const btcDecimal = 6;
const usdcDecimal = 6;

const CONSTANTS = Object.entries(IDL.constants);
export const MAX_BIN_PER_ARRAY = BigInt(
  CONSTANTS.find(([k, v]) => v.name == "MAX_BIN_PER_ARRAY")[1].value,
);

const DEFAULT_ACTIVE_ID = 1;
const DEFAULT_BIN_STEP = 10;
const DEFAULT_BASE_FACTOR_2 = 4000;

const programId = LBCLMM_PROGRAM_IDS["localhost"];
const opt: Opt = { cluster: "localhost" };

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

let BTC: Address;
let USDC: Address;
let lbPairPubkey: Address;
let userBTC: Address;
let userUSDC: Address;
let presetParamPda2: Address;
let position: Address;

async function closeAndCreateNewPositionWithSpotLiquidity(
  dlmm: DLMM,
  owner: KeyPairSigner,
) {
  if (position) {
    const positionState = (await fetchPositionV2(rpc, position)).data;
    const dlmm2 = await DLMM.create(rpc, positionState.lbPair, opt);

    const txs = await dlmm2.removeLiquidity({
      user: owner,
      position,
      fromBinId: positionState.lowerBinId,
      toBinId: positionState.upperBinId,
      shouldClaimAndClose: true,
      bps: BASIS_POINT_MAX,
    });

    await Promise.all(
      txs.map((tx) => sendTransaction(svm, tx.instructions, owner)),
    );
  }
  console.log("Create empty position");
  const positionKp = await generateKeyPairSigner();
  position = positionKp.address;

  const lowerBinId = DEFAULT_ACTIVE_ID - 34;
  const upperBinId = DEFAULT_ACTIVE_ID + 34;

  let rawTx = await dlmm.createEmptyPosition({
    positionPubKey: positionKp,
    minBinId: lowerBinId,
    maxBinId: upperBinId,
    user: adminKeypair,
  });

  await sendTransaction(svm, rawTx.instructions, adminKeypair);

  const positionState = (await fetchPositionV2(rpc, position)).data;

  let addTx = await dlmm.addLiquidityByStrategy({
    positionPubKey: position,
    totalXAmount: 1_000_000_000n,
    totalYAmount: 1_000_000_000n,
    strategy: {
      strategyType: StrategyType.Spot,
      minBinId: positionState.lowerBinId,
      maxBinId: positionState.upperBinId,
    },
    user: adminKeypair,
    slippage: 0,
  });

  await sendTransaction(svm, addTx.instructions, adminKeypair);
}

describe("Rebalance with strategy", () => {
  beforeAll(() => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);
  });

  beforeEach(async () => {
    svm.airdrop(operatorKeypair.address, lamports(10n * LAMPORTS_PER_SOL));

    BTC = await createMint(svm, adminKeypair, btcDecimal);

    USDC = await createMint(svm, adminKeypair, usdcDecimal);

    userBTC = await getOrCreateAssociatedTokenAccount(
      svm,
      adminKeypair,
      BTC,
      adminKeypair.address,
    );

    userUSDC = await getOrCreateAssociatedTokenAccount(
      svm,
      adminKeypair,
      USDC,
      adminKeypair.address,
    );

    await mintTo(
      svm,
      adminKeypair,
      BTC,
      adminKeypair,
      adminKeypair.address,
      100_000_000n * 10n ** BigInt(btcDecimal),
    );

    await mintTo(
      svm,
      adminKeypair,
      USDC,
      adminKeypair,
      adminKeypair.address,
      100_000_000n * 10n ** BigInt(usdcDecimal),
    );

    const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc, opt);

    const index = presetParameter2.length + randomInt(1000);

    [presetParamPda2] = await derivePresetParameterWithIndex(index, programId);

    const operatorPda = await createWhitelistOperator(
      svm,
      adminKeypair,
      operatorKeypair.address,
      [OperatorPermission.InitializePresetParameter],
      programId,
    );

    const presetParamState2 = await fetchMaybePresetParameter2(
      rpc,
      presetParamPda2,
    );

    if (!presetParamState2.exists) {
      const initIx = getInitializePresetParameterInstruction(
        {
          signer: operatorKeypair,
          presetParameter: presetParamPda2,
          systemProgram: SYSTEM_PROGRAM_ADDRESS,
          operator: operatorPda,
          payer: operatorKeypair,
          ix: {
            index,
            binStep: DEFAULT_BIN_STEP,
            baseFactor: DEFAULT_BASE_FACTOR_2,
            concreteFunctionType: ConcreteFunctionType.LimitOrder,
            filterPeriod: 30,
            decayPeriod: 600,
            reductionFactor: 5000,
            variableFeeControl: 40000,
            protocolShare: 0,
            maxVolatilityAccumulator: 350000,
            baseFeePowerFactor: 0,
            collectFeeMode: 0,
          },
        },
        { programAddress: programId },
      );

      await sendTransaction(svm, [initIx], operatorKeypair);
    }

    console.log("Create lb pair");
    let rawTx = await DLMM.createLbPair2(
      rpc,
      adminKeypair,
      BTC,
      USDC,
      presetParamPda2,
      DEFAULT_ACTIVE_ID,
      opt,
    );
    await sendTransaction(svm, rawTx.instructions, adminKeypair);

    [lbPairPubkey] = await deriveLbPairWithPresetParamWithIndexKey(
      presetParamPda2,
      BTC,
      USDC,
      programId,
    );

    const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
  });

  describe("Balanced strategy", () => {
    it("Without adjust liquidity", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);

        for (const swapForY of [true, false]) {
          console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
          await swap(svm, swapForY, 250_000_000n, dlmm, adminKeypair);
          await dlmm.refetchStates();
          console.log(`After swap active id ${dlmm.lbPair.activeId}`);

          let parsedPosition = await dlmm.getPosition(position);

          let beforeBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let beforeBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          const { rebalancePosition, simulationResult } =
            await dlmm.simulateRebalancePositionWithBalancedStrategy(
              position,
              parsedPosition.positionData,
              strategy,
              0n,
              0n,
              0,
              0,
            );

          const { initBinArrayInstructions, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
              adminKeypair,
              0,
            );

          await Promise.all(
            initBinArrayInstructions.map((ix) =>
              sendTransaction(svm, [ix], adminKeypair),
            ),
          );

          const beforeUsdcBalance = getBalance(svm, userUSDC);

          const beforeBtcBalance = getBalance(svm, userBTC);

          await sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );

          const afterUsdcBalance = getBalance(svm, userUSDC);

          const afterBtcBalance = getBalance(svm, userBTC);

          expect(afterUsdcBalance >= beforeUsdcBalance).toBeTruthy();
          expect(afterBtcBalance >= beforeBtcBalance).toBeTruthy();

          console.log("Before liquidity");
          logPositionLiquidities(parsedPosition.positionData);
          parsedPosition = await dlmm.getPosition(position);
          console.log("After liquidity");
          logPositionLiquidities(parsedPosition.positionData);

          let afterBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let afterBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
          expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

          assertEqRebalanceSimulationWithActualResult(
            rebalancePosition,
            parsedPosition,
          );
        }
      }
    });

    it("Deposit more at bid side", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        for (const swapForY of [true, false]) {
          console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
          await swap(svm, swapForY, 250_000_000n, dlmm, adminKeypair);
          await dlmm.refetchStates();
          console.log(`After swap active id ${dlmm.lbPair.activeId}`);

          let parsedPosition = await dlmm.getPosition(position);

          let beforeBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let beforeBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          const { rebalancePosition, simulationResult } =
            await dlmm.simulateRebalancePositionWithBalancedStrategy(
              position,
              parsedPosition.positionData,
              strategy,
              0n,
              100_000_000n,
              0,
              0,
            );

          const { initBinArrayInstructions, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
              adminKeypair,
              0,
            );

          await Promise.all(
            initBinArrayInstructions.map((ix) =>
              sendTransaction(svm, [ix], adminKeypair),
            ),
          );

          const beforeUsdcBalance = getBalance(svm, userUSDC);

          const beforeBtcBalance = getBalance(svm, userBTC);

          await sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );

          const afterUsdcBalance = getBalance(svm, userUSDC);

          const afterBtcBalance = getBalance(svm, userBTC);

          expect(afterUsdcBalance < beforeUsdcBalance).toBeTruthy();
          expect(afterBtcBalance >= beforeBtcBalance).toBeTruthy();

          console.log("Before liquidity");
          logPositionLiquidities(parsedPosition.positionData);
          parsedPosition = await dlmm.getPosition(position);
          console.log("After liquidity");
          logPositionLiquidities(parsedPosition.positionData);

          let afterBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let afterBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
          expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

          assertEqRebalanceSimulationWithActualResult(
            rebalancePosition,
            parsedPosition,
          );
        }
      }
    });

    it("Deposit more at ask side", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        for (const swapForY of [true, false]) {
          console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
          await swap(svm, swapForY, 250_000_000n, dlmm, adminKeypair);
          await dlmm.refetchStates();
          console.log(`After swap active id ${dlmm.lbPair.activeId}`);

          let parsedPosition = await dlmm.getPosition(position);

          let beforeBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let beforeBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          const { rebalancePosition, simulationResult } =
            await dlmm.simulateRebalancePositionWithBalancedStrategy(
              position,
              parsedPosition.positionData,
              strategy,
              100_000_000n,
              0n,
              0,
              0,
            );

          const { initBinArrayInstructions, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
              adminKeypair,
              0,
            );

          await Promise.all(
            initBinArrayInstructions.map((ix) =>
              sendTransaction(svm, [ix], adminKeypair),
            ),
          );

          const beforeUsdcBalance = getBalance(svm, userUSDC);

          const beforeBtcBalance = getBalance(svm, userBTC);

          await sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );

          const afterUsdcBalance = getBalance(svm, userUSDC);

          const afterBtcBalance = getBalance(svm, userBTC);

          expect(afterUsdcBalance >= beforeUsdcBalance).toBeTruthy();
          expect(afterBtcBalance < beforeBtcBalance).toBeTruthy();

          console.log("Before liquidity");
          logPositionLiquidities(parsedPosition.positionData);
          parsedPosition = await dlmm.getPosition(position);
          console.log("After liquidity");
          logPositionLiquidities(parsedPosition.positionData);

          let afterBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let afterBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
          expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

          assertEqRebalanceSimulationWithActualResult(
            rebalancePosition,
            parsedPosition,
          );
        }
      }
    });

    it("Deposit more at both side", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        for (const swapForY of [true, false]) {
          console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
          await swap(svm, swapForY, 250_000_000n, dlmm, adminKeypair);
          await dlmm.refetchStates();
          console.log(`After swap active id ${dlmm.lbPair.activeId}`);

          let parsedPosition = await dlmm.getPosition(position);

          let beforeBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let beforeBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          const { rebalancePosition, simulationResult } =
            await dlmm.simulateRebalancePositionWithBalancedStrategy(
              position,
              parsedPosition.positionData,
              strategy,
              100_000_000n,
              100_000_000n,
              0,
              0,
            );

          const { initBinArrayInstructions, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
              adminKeypair,
              0,
            );

          await Promise.all(
            initBinArrayInstructions.map((ix) =>
              sendTransaction(svm, [ix], adminKeypair),
            ),
          );

          const beforeUsdcBalance = getBalance(svm, userUSDC);

          const beforeBtcBalance = getBalance(svm, userBTC);

          await sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );

          const afterUsdcBalance = getBalance(svm, userUSDC);

          const afterBtcBalance = getBalance(svm, userBTC);

          expect(afterUsdcBalance < beforeUsdcBalance).toBeTruthy();
          expect(afterBtcBalance < beforeBtcBalance).toBeTruthy();

          console.log("Before liquidity");
          logPositionLiquidities(parsedPosition.positionData);
          parsedPosition = await dlmm.getPosition(position);
          console.log("After liquidity");
          logPositionLiquidities(parsedPosition.positionData);

          let afterBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let afterBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
          expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

          assertEqRebalanceSimulationWithActualResult(
            rebalancePosition,
            parsedPosition,
          );
        }
      }
    });

    it("Withdraw more at bid side", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        for (const swapForY of [true, false]) {
          console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
          await swap(svm, swapForY, 250_000_000n, dlmm, adminKeypair);
          await dlmm.refetchStates();
          console.log(`After swap active id ${dlmm.lbPair.activeId}`);

          let parsedPosition = await dlmm.getPosition(position);

          let beforeBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let beforeBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          const { rebalancePosition, simulationResult } =
            await dlmm.simulateRebalancePositionWithBalancedStrategy(
              position,
              parsedPosition.positionData,
              strategy,
              0n,
              0n,
              0,
              5000,
            );

          const { initBinArrayInstructions, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
              adminKeypair,
              0,
            );

          await Promise.all(
            initBinArrayInstructions.map((ix) =>
              sendTransaction(svm, [ix], adminKeypair),
            ),
          );

          const beforeUsdcBalance = getBalance(svm, userUSDC);

          const beforeBtcBalance = getBalance(svm, userBTC);

          await sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );

          const afterUsdcBalance = getBalance(svm, userUSDC);

          const afterBtcBalance = getBalance(svm, userBTC);

          const minPositionYAmountWithdrawn =
            (BigInt(parsedPosition.positionData.totalYAmount) * 5000n) /
            BigInt(BASIS_POINT_MAX);

          expect(afterUsdcBalance > beforeUsdcBalance).toBeTruthy();
          const usdcDiff = afterUsdcBalance - beforeUsdcBalance;
          expect(usdcDiff >= minPositionYAmountWithdrawn).toBeTruthy();

          assertionWithTolerance(afterBtcBalance, beforeBtcBalance, 1000n);

          console.log("Before liquidity");
          logPositionLiquidities(parsedPosition.positionData);
          parsedPosition = await dlmm.getPosition(position);
          console.log("After liquidity");
          logPositionLiquidities(parsedPosition.positionData);

          let afterBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let afterBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
          expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

          assertEqRebalanceSimulationWithActualResult(
            rebalancePosition,
            parsedPosition,
          );
        }
      }
    });

    it("Withdraw more at ask side", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        for (const swapForY of [true, false]) {
          console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
          await swap(svm, swapForY, 250_000_000n, dlmm, adminKeypair);
          await dlmm.refetchStates();
          console.log(`After swap active id ${dlmm.lbPair.activeId}`);

          let parsedPosition = await dlmm.getPosition(position);

          let beforeBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let beforeBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          const { rebalancePosition, simulationResult } =
            await dlmm.simulateRebalancePositionWithBalancedStrategy(
              position,
              parsedPosition.positionData,
              strategy,
              0n,
              0n,
              5000,
              0,
            );

          const { initBinArrayInstructions, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
              adminKeypair,
              0,
            );

          await Promise.all(
            initBinArrayInstructions.map((ix) =>
              sendTransaction(svm, [ix], adminKeypair),
            ),
          );

          const beforeUsdcBalance = getBalance(svm, userUSDC);

          const beforeBtcBalance = getBalance(svm, userBTC);

          await sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );

          const afterUsdcBalance = getBalance(svm, userUSDC);

          const afterBtcBalance = getBalance(svm, userBTC);

          const positionWithdrawnXAMount =
            (BigInt(parsedPosition.positionData.totalXAmount) * 5000n) / 10000n;

          const btcDiff = afterBtcBalance - beforeBtcBalance;

          assertionWithPercentageTolerance(
            btcDiff,
            positionWithdrawnXAMount,
            0.05,
          );
          assertionWithTolerance(afterUsdcBalance, beforeUsdcBalance, 1000n);

          console.log("Before liquidity");
          logPositionLiquidities(parsedPosition.positionData);
          parsedPosition = await dlmm.getPosition(position);
          console.log("After liquidity");
          logPositionLiquidities(parsedPosition.positionData);

          let afterBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let afterBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
          expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

          assertEqRebalanceSimulationWithActualResult(
            rebalancePosition,
            parsedPosition,
          );
        }
      }
    });

    it("Withdraw more at both side", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        for (const swapForY of [true, false]) {
          console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
          await swap(svm, swapForY, 250_000_000n, dlmm, adminKeypair);
          await dlmm.refetchStates();
          console.log(`After swap active id ${dlmm.lbPair.activeId}`);

          let parsedPosition = await dlmm.getPosition(position);

          let beforeBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let beforeBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          const { rebalancePosition, simulationResult } =
            await dlmm.simulateRebalancePositionWithBalancedStrategy(
              position,
              parsedPosition.positionData,
              strategy,
              0n,
              5000n,
              5000,
              0,
            );

          const { initBinArrayInstructions, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
              adminKeypair,
              0,
            );

          await Promise.all(
            initBinArrayInstructions.map((ix) =>
              sendTransaction(svm, [ix], adminKeypair),
            ),
          );

          const beforeUsdcBalance = getBalance(svm, userUSDC);

          const beforeBtcBalance = getBalance(svm, userBTC);

          await sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );

          const afterUsdcBalance = getBalance(svm, userUSDC);

          const afterBtcBalance = getBalance(svm, userBTC);

          const positionWithdrawnXAMount =
            (BigInt(parsedPosition.positionData.totalXAmount) * 5000n) / 10000n;

          const positionWithdrawnYAMount =
            (BigInt(parsedPosition.positionData.totalYAmount) * 5000n) / 10000n;

          const btcDiff = afterBtcBalance - beforeBtcBalance;
          const usdcDiff = afterUsdcBalance - beforeUsdcBalance;

          assertionWithPercentageTolerance(
            btcDiff,
            positionWithdrawnXAMount,
            0.05,
          );
          assertionWithPercentageTolerance(
            usdcDiff,
            positionWithdrawnYAMount,
            0.05,
          );

          console.log("Before liquidity");
          logPositionLiquidities(parsedPosition.positionData);
          parsedPosition = await dlmm.getPosition(position);
          console.log("After liquidity");
          logPositionLiquidities(parsedPosition.positionData);

          let afterBinPerBidSide =
            dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
          let afterBinPerAskSide =
            parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

          expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
          expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

          assertEqRebalanceSimulationWithActualResult(
            rebalancePosition,
            parsedPosition,
          );
        }
      }
    });

    it("DCA buy", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
        await swap(svm, true, 250_000_000n, dlmm, adminKeypair);
        await dlmm.refetchStates();
        console.log(`After swap active id ${dlmm.lbPair.activeId}`);

        let parsedPosition = await dlmm.getPosition(position);

        let beforeBinPerBidSide =
          dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
        let beforeBinPerAskSide =
          parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

        const { rebalancePosition, simulationResult } =
          await dlmm.simulateRebalancePositionWithBalancedStrategy(
            position,
            parsedPosition.positionData,
            strategy,
            0n,
            0n,
            10000,
            0,
          );

        const { initBinArrayInstructions, rebalancePositionInstruction } =
          await dlmm.rebalancePosition(
            { rebalancePosition, simulationResult },
            0,
            adminKeypair,
            adminKeypair,
            0,
          );

        await Promise.all(
          initBinArrayInstructions.map((ix) =>
            sendTransaction(svm, [ix], adminKeypair),
          ),
        );

        await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

        console.log("Before liquidity");
        logPositionLiquidities(parsedPosition.positionData);
        parsedPosition = await dlmm.getPosition(position);
        console.log("After liquidity");
        logPositionLiquidities(parsedPosition.positionData);

        expect(
          BigInt(parsedPosition.positionData.totalXAmount) +
            parsedPosition.positionData.feeX ===
            0n,
        ).toBeTruthy();

        let afterBinPerBidSide =
          dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
        let afterBinPerAskSide =
          parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

        expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
        expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

        assertEqRebalanceSimulationWithActualResult(
          rebalancePosition,
          parsedPosition,
        );
      }
    });

    it("DCA sell", async () => {
      for (const strategy of [
        StrategyType.Spot,
        StrategyType.Curve,
        StrategyType.BidAsk,
      ]) {
        const dlmm = await DLMM.create(rpc, lbPairPubkey, opt);
        await closeAndCreateNewPositionWithSpotLiquidity(dlmm, adminKeypair);
        console.log(`Before swap active id ${dlmm.lbPair.activeId}`);
        await swap(svm, false, 250_000_000n, dlmm, adminKeypair);
        await dlmm.refetchStates();
        console.log(`After swap active id ${dlmm.lbPair.activeId}`);

        let parsedPosition = await dlmm.getPosition(position);

        let beforeBinPerBidSide =
          dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
        let beforeBinPerAskSide =
          parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

        const { rebalancePosition, simulationResult } =
          await dlmm.simulateRebalancePositionWithBalancedStrategy(
            position,
            parsedPosition.positionData,
            strategy,
            0n,
            0n,
            0,
            10000,
          );

        const { initBinArrayInstructions, rebalancePositionInstruction } =
          await dlmm.rebalancePosition(
            { rebalancePosition, simulationResult },
            0,
            adminKeypair,
            adminKeypair,
            0,
          );

        await Promise.all(
          initBinArrayInstructions.map((ix) =>
            sendTransaction(svm, [ix], adminKeypair),
          ),
        );

        await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

        console.log("Before liquidity");
        logPositionLiquidities(parsedPosition.positionData);
        parsedPosition = await dlmm.getPosition(position);
        console.log("After liquidity");
        logPositionLiquidities(parsedPosition.positionData);

        expect(
          BigInt(parsedPosition.positionData.totalYAmount) +
            parsedPosition.positionData.feeY ===
            0n,
        ).toBeTruthy();

        let afterBinPerBidSide =
          dlmm.lbPair.activeId - parsedPosition.positionData.lowerBinId;
        let afterBinPerAskSide =
          parsedPosition.positionData.upperBinId - dlmm.lbPair.activeId;

        expect(beforeBinPerBidSide).not.toBe(beforeBinPerAskSide);
        expect(afterBinPerBidSide).toBe(afterBinPerAskSide);

        assertEqRebalanceSimulationWithActualResult(
          rebalancePosition,
          parsedPosition,
        );
      }
    });
  });
});
