import { randomInt } from "crypto";
import {
  generateKeyPairSigner,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { assertAccountExists } from "@solana/kit";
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
} from "../dlmm/helpers";
import {
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
} from "../dlmm/helpers/rebalance";
import { DLMM } from "../dlmm/index";
import { LbPosition, StrategyType } from "../dlmm/types";
import {
  fetchMaybePresetParameter2,
  getInitializePresetParameterInstruction,
} from "../generated";
import {
  assertEqRebalanceSimulationWithActualResult,
  createWhitelistOperator,
  OperatorPermission,
} from "./helper";
import {
  createMint,
  createSvmRpc,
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
const BIN_ARRAY_BITMAP_SIZE = BigInt(
  CONSTANTS.find(([k, v]) => v.name == "BIN_ARRAY_BITMAP_SIZE")[1].value,
);
export const MAX_BIN_PER_ARRAY = BigInt(
  CONSTANTS.find(([k, v]) => v.name == "MAX_BIN_PER_ARRAY")[1].value,
);

const DEFAULT_ACTIVE_ID = 1;
const DEFAULT_BIN_STEP = 10;
const DEFAULT_BASE_FACTOR_2 = 4000;

const programId = LBCLMM_PROGRAM_IDS["localhost"];

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

let BTC: Address;
let USDC: Address;
let lbPairPubkey: Address;
let userBTC: Address;
let userUSDC: Address;
let presetParamPda2: Address;

const strategySet: StrategyType[] = [
  StrategyType.Spot,
  StrategyType.BidAsk,
  StrategyType.Curve,
];

function getAccountLamports(address: Address) {
  const account = svm.getAccount(address);
  assertAccountExists(account);
  return account.lamports;
}

describe("Rebalance", () => {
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

    const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc, {
      cluster: "localhost",
    });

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

    let rawTx = await DLMM.createLbPair2(
      rpc,
      adminKeypair,
      BTC,
      USDC,
      presetParamPda2,
      DEFAULT_ACTIVE_ID,
      { cluster: "localhost" },
    );
    await sendTransaction(svm, rawTx.instructions, adminKeypair);

    [lbPairPubkey] = await deriveLbPairWithPresetParamWithIndexKey(
      presetParamPda2,
      BTC,
      USDC,
      programId,
    );
  });

  it("Rebalance with only deposit and auto shrink position", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });

    for (const strategy of strategySet) {
      const positionKeypair = await generateKeyPairSigner();

      const initPositionTx = await dlmm.createEmptyPosition({
        positionPubKey: positionKeypair,
        user: adminKeypair,
        minBinId: dlmm.lbPair.activeId - 30,
        maxBinId: dlmm.lbPair.activeId + 30,
      });

      await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

      const beforePositionLamports = getAccountLamports(
        positionKeypair.address,
      );

      const beforePosition = await dlmm.getPosition(positionKeypair.address);

      const strategyParamBuilder =
        getLiquidityStrategyParameterBuilder(strategy);

      const minDeltaId = -10;
      const maxDeltaId = 20;
      const amountX = 10_000_000n;
      const amountY = 10_000_000n;
      const favorXInActiveBin = false;

      const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        dlmm.lbPair.binStep,
        favorXInActiveBin,
        dlmm.lbPair.activeId,
        strategyParamBuilder,
      );

      const { simulationResult, rebalancePosition } =
        await dlmm.simulateRebalancePosition(
          positionKeypair.address,
          beforePosition.positionData,
          true,
          true,
          [
            {
              x0,
              y0,
              deltaX,
              deltaY,
              minDeltaId,
              maxDeltaId,
              favorXInActiveBin,
            },
          ],
          [
            {
              minBinId: beforePosition.positionData.lowerBinId,
              maxBinId: beforePosition.positionData.upperBinId,
              bps: BASIS_POINT_MAX,
            },
          ],
        );

      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(
          { simulationResult, rebalancePosition },
          0,
          adminKeypair,
        );

      await Promise.all(
        initBinArrayInstructions.map((ix) =>
          sendTransaction(svm, [ix], adminKeypair),
        ),
      );

      await sendTransaction(
        svm,
        rebalancePositionInstruction,
        adminKeypair,
      ).then(console.log);

      const afterPositionLamports = getAccountLamports(positionKeypair.address);
      const afterPosition = await dlmm.getPosition(positionKeypair.address);

      assertEqRebalanceSimulationWithActualResult(
        rebalancePosition,
        afterPosition,
      );

      const rentalChanges = afterPositionLamports - beforePositionLamports;

      expect(rentalChanges.toString()).toBe(
        simulationResult.rentalCostLamports.toString(),
      );

      const [beforeWidth, afterWidth] = getBeforeAfterPositionWidth(
        beforePosition,
        afterPosition,
      );

      expect(afterWidth).toBeLessThan(beforeWidth);
      await dlmm.refetchStates();
    }
  });

  it("Rebalance with single bin deposit", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });

    for (const strategy of strategySet) {
      const positionKeypair = await generateKeyPairSigner();

      const initPositionTx = await dlmm.createEmptyPosition({
        positionPubKey: positionKeypair,
        user: adminKeypair,
        minBinId: dlmm.lbPair.activeId - 30,
        maxBinId: dlmm.lbPair.activeId + 30,
      });

      await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

      const beforePositionLamports = getAccountLamports(
        positionKeypair.address,
      );

      const beforePosition = await dlmm.getPosition(positionKeypair.address);

      const strategyParamBuilder =
        getLiquidityStrategyParameterBuilder(strategy);

      const minDeltaId = 0;
      const maxDeltaId = 0;
      const amountX = 10_000_000n;
      const amountY = 10_000_000n;
      const favorXInActiveBin = false;

      const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        dlmm.lbPair.binStep,
        favorXInActiveBin,
        dlmm.lbPair.activeId,
        strategyParamBuilder,
      );

      const { simulationResult, rebalancePosition } =
        await dlmm.simulateRebalancePosition(
          positionKeypair.address,
          beforePosition.positionData,
          true,
          true,
          [
            {
              x0,
              y0,
              deltaX,
              deltaY,
              minDeltaId,
              maxDeltaId,
              favorXInActiveBin,
            },
          ],
          [
            {
              minBinId: beforePosition.positionData.lowerBinId,
              maxBinId: beforePosition.positionData.upperBinId,
              bps: BASIS_POINT_MAX,
            },
          ],
        );

      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(
          { simulationResult, rebalancePosition },
          0,
          adminKeypair,
        );

      await Promise.all(
        initBinArrayInstructions.map((ix) =>
          sendTransaction(svm, [ix], adminKeypair),
        ),
      );

      await sendTransaction(
        svm,
        rebalancePositionInstruction,
        adminKeypair,
      ).then(console.log);

      const afterPositionLamports = getAccountLamports(positionKeypair.address);
      const afterPosition = await dlmm.getPosition(positionKeypair.address);

      assertEqRebalanceSimulationWithActualResult(
        rebalancePosition,
        afterPosition,
      );

      const rentalChanges = afterPositionLamports - beforePositionLamports;

      expect(rentalChanges.toString()).toBe(
        simulationResult.rentalCostLamports.toString(),
      );

      const [_beforeWidth, afterWidth] = getBeforeAfterPositionWidth(
        beforePosition,
        afterPosition,
      );

      expect(afterWidth).toBe(1);
      await dlmm.refetchStates();
    }
  });

  it("Rebalance with only deposit and auto expand position", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });

    for (const strategy of strategySet) {
      const positionKeypair = await generateKeyPairSigner();

      const initPositionTx = await dlmm.createEmptyPosition({
        positionPubKey: positionKeypair,
        user: adminKeypair,
        minBinId: dlmm.lbPair.activeId - 30,
        maxBinId: dlmm.lbPair.activeId + 30,
      });

      await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

      const beforePositionLamports = getAccountLamports(
        positionKeypair.address,
      );

      const beforePosition = await dlmm.getPosition(positionKeypair.address);

      const minDeltaId = -50;
      const maxDeltaId = 50;
      const amountX = 10_000_000n;
      const amountY = 10_000_000n;
      const favorXInActiveBin = false;

      const strategyParamBuilder =
        getLiquidityStrategyParameterBuilder(strategy);
      const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        dlmm.lbPair.binStep,
        favorXInActiveBin,
        dlmm.lbPair.activeId,
        strategyParamBuilder,
      );

      const { simulationResult, rebalancePosition } =
        await dlmm.simulateRebalancePosition(
          positionKeypair.address,
          beforePosition.positionData,
          true,
          true,
          [
            {
              minDeltaId,
              maxDeltaId,
              x0,
              y0,
              deltaX,
              deltaY,
              favorXInActiveBin,
            },
          ],
          [
            {
              minBinId: beforePosition.positionData.lowerBinId,
              maxBinId: beforePosition.positionData.upperBinId,
              bps: BASIS_POINT_MAX,
            },
          ],
        );

      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(
          { simulationResult, rebalancePosition },
          0,
          adminKeypair,
        );

      await Promise.all(
        initBinArrayInstructions.map((ix) =>
          sendTransaction(svm, [ix], adminKeypair),
        ),
      );

      await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

      const afterPositionLamports = getAccountLamports(positionKeypair.address);
      const afterPosition = await dlmm.getPosition(positionKeypair.address);

      assertEqRebalanceSimulationWithActualResult(
        rebalancePosition,
        afterPosition,
      );

      const rentalChanges = afterPositionLamports - beforePositionLamports;

      expect(rentalChanges.toString()).toBe(
        simulationResult.rentalCostLamports.toString(),
      );

      const [beforeWidth, afterWidth] = getBeforeAfterPositionWidth(
        beforePosition,
        afterPosition,
      );

      expect(afterWidth).toBeGreaterThan(beforeWidth);
      await dlmm.refetchStates();
    }
  });

  it("Rebalance with claim fee + withdraw + deposit and auto shrink position", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });

    for (const strategy of strategySet) {
      const positionKeypair = await generateKeyPairSigner();

      const initPositionTx = await dlmm.createEmptyPosition({
        positionPubKey: positionKeypair,
        user: adminKeypair,
        minBinId: dlmm.lbPair.activeId - 30,
        maxBinId: dlmm.lbPair.activeId + 30,
      });

      await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

      console.log("Deposit and generate swap fees");
      {
        const beforePosition = await dlmm.getPosition(positionKeypair.address);

        const minDeltaId =
          beforePosition.positionData.lowerBinId - dlmm.lbPair.activeId;
        const maxDeltaId =
          beforePosition.positionData.upperBinId - dlmm.lbPair.activeId;

        const amountX = 100_000_000n;
        const amountY = 100_000_000n;
        const favorXInActiveBin = false;

        const strategyParamBuilder =
          getLiquidityStrategyParameterBuilder(strategy);
        const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
          amountX,
          amountY,
          minDeltaId,
          maxDeltaId,
          dlmm.lbPair.binStep,
          favorXInActiveBin,
          dlmm.lbPair.activeId,
          strategyParamBuilder,
        );

        const { simulationResult, rebalancePosition } =
          await dlmm.simulateRebalancePosition(
            positionKeypair.address,
            beforePosition.positionData,
            true,
            true,
            [
              {
                minDeltaId,
                maxDeltaId,
                x0,
                y0,
                deltaX,
                deltaY,
                favorXInActiveBin,
              },
            ],
            [
              {
                minBinId: beforePosition.positionData.lowerBinId,
                maxBinId: beforePosition.positionData.upperBinId,
                bps: BASIS_POINT_MAX,
              },
            ],
          );

        const { initBinArrayInstructions, rebalancePositionInstruction } =
          await dlmm.rebalancePosition(
            { simulationResult, rebalancePosition },
            0,
            adminKeypair,
          );

        await Promise.all(
          initBinArrayInstructions.map((ix) =>
            sendTransaction(svm, [ix], adminKeypair),
          ),
        );

        await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

        for (const swapXToY of [true, false]) {
          const binArraysForSwap = await dlmm.getBinArrayForSwap(swapXToY, 3);

          const [inToken, outToken] = swapXToY
            ? [dlmm.lbPair.tokenXMint, dlmm.lbPair.tokenYMint]
            : [dlmm.lbPair.tokenYMint, dlmm.lbPair.tokenXMint];

          const inAmount = 100_000n;

          const { outAmount, binArraysPubkey } = dlmm.swapQuote(
            inAmount,
            swapXToY,
            0,
            binArraysForSwap,
            true,
          );

          const swapTx = await dlmm.swap({
            inToken,
            outToken,
            inAmount,
            minOutAmount: 0n,
            binArraysPubkey,
            user: adminKeypair,
            lbPair: dlmm.pubkey,
          });

          await sendTransaction(svm, swapTx.instructions, adminKeypair);
        }
      }

      console.log("Rebalance");
      let beforePosition = await dlmm.getPosition(positionKeypair.address);

      const minDeltaId =
        beforePosition.positionData.lowerBinId - dlmm.lbPair.activeId + 10;
      const maxDeltaId =
        beforePosition.positionData.upperBinId - dlmm.lbPair.activeId - 10;
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const favorXInActiveBin = false;

      const strategyParamBuilder =
        getLiquidityStrategyParameterBuilder(strategy);
      const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        dlmm.lbPair.binStep,
        favorXInActiveBin,
        dlmm.lbPair.activeId,
        strategyParamBuilder,
      );

      // Rebalance
      const { simulationResult, rebalancePosition } =
        await dlmm.simulateRebalancePosition(
          positionKeypair.address,
          beforePosition.positionData,
          true,
          true,
          [
            {
              x0,
              y0,
              deltaX,
              deltaY,
              maxDeltaId,
              minDeltaId,
              favorXInActiveBin,
            },
          ],
          [
            {
              minBinId: beforePosition.positionData.lowerBinId,
              maxBinId: beforePosition.positionData.upperBinId,
              bps: BASIS_POINT_MAX,
            },
          ],
        );

      const beforePositionLamports = getAccountLamports(
        positionKeypair.address,
      );

      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(
          { simulationResult, rebalancePosition },
          0,
          adminKeypair,
        );

      await Promise.all(
        initBinArrayInstructions.map((ix) =>
          sendTransaction(svm, [ix], adminKeypair),
        ),
      );

      await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

      const afterPositionLamports = getAccountLamports(positionKeypair.address);

      const afterPosition = await dlmm.getPosition(positionKeypair.address);

      assertEqRebalanceSimulationWithActualResult(
        rebalancePosition,
        afterPosition,
      );

      const rentalChanges = afterPositionLamports - beforePositionLamports;

      expect(rentalChanges.toString()).toBe(
        simulationResult.rentalCostLamports.toString(),
      );

      const [beforeWidth, afterWidth] = getBeforeAfterPositionWidth(
        beforePosition,
        afterPosition,
      );

      expect(afterWidth).toBeLessThan(beforeWidth);

      // Clean up
      await dlmm
        .simulateRebalancePosition(
          positionKeypair.address,
          afterPosition.positionData,
          true,
          true,
          [],
          [
            {
              minBinId: afterPosition.positionData.lowerBinId,
              maxBinId: afterPosition.positionData.upperBinId,
              bps: BASIS_POINT_MAX,
            },
          ],
        )
        .then(async ({ rebalancePosition, simulationResult }) => {
          const { initBinArrayInstructions: _, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
            );

          return sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );
        });

      await dlmm.refetchStates();
    }
  });

  it("Rebalance with claim fee + withdraw + deposit and auto expand position", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });
    for (const strategy of strategySet) {
      const positionKeypair = await generateKeyPairSigner();

      const initPositionTx = await dlmm.createEmptyPosition({
        positionPubKey: positionKeypair,
        user: adminKeypair,
        minBinId: dlmm.lbPair.activeId - 30,
        maxBinId: dlmm.lbPair.activeId + 30,
      });

      await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

      console.log("Deposit and generate swap fees");
      {
        const beforePosition = await dlmm.getPosition(positionKeypair.address);

        const minDeltaId =
          beforePosition.positionData.lowerBinId - dlmm.lbPair.activeId;
        const maxDeltaId =
          beforePosition.positionData.upperBinId - dlmm.lbPair.activeId;
        const amountX = 100_000_000n;
        const amountY = 100_000_000n;
        const favorXInActiveBin = false;

        const strategyParamBuilder =
          getLiquidityStrategyParameterBuilder(strategy);
        const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
          amountX,
          amountY,
          minDeltaId,
          maxDeltaId,
          dlmm.lbPair.binStep,
          favorXInActiveBin,
          dlmm.lbPair.activeId,
          strategyParamBuilder,
        );

        const { simulationResult, rebalancePosition } =
          await dlmm.simulateRebalancePosition(
            positionKeypair.address,
            beforePosition.positionData,
            true,
            true,
            [
              {
                x0,
                y0,
                deltaX,
                deltaY,
                maxDeltaId,
                minDeltaId,
                favorXInActiveBin,
              },
            ],
            [
              {
                minBinId: beforePosition.positionData.lowerBinId,
                maxBinId: beforePosition.positionData.upperBinId,
                bps: BASIS_POINT_MAX,
              },
            ],
          );

        const { initBinArrayInstructions, rebalancePositionInstruction } =
          await dlmm.rebalancePosition(
            { simulationResult, rebalancePosition },
            0,
            adminKeypair,
          );

        await Promise.all(
          initBinArrayInstructions.map((ix) =>
            sendTransaction(svm, [ix], adminKeypair),
          ),
        );

        await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

        for (const swapXToY of [true, false]) {
          const binArraysForSwap = await dlmm.getBinArrayForSwap(swapXToY, 3);

          const [inToken, outToken] = swapXToY
            ? [dlmm.lbPair.tokenXMint, dlmm.lbPair.tokenYMint]
            : [dlmm.lbPair.tokenYMint, dlmm.lbPair.tokenXMint];

          const inAmount = 100_000n;

          const { outAmount, binArraysPubkey } = dlmm.swapQuote(
            inAmount,
            swapXToY,
            0,
            binArraysForSwap,
            true,
          );

          const swapTx = await dlmm.swap({
            inToken,
            outToken,
            inAmount,
            minOutAmount: 0n,
            binArraysPubkey,
            user: adminKeypair,
            lbPair: dlmm.pubkey,
          });

          await sendTransaction(svm, swapTx.instructions, adminKeypair);
        }
      }

      console.log("Rebalance");
      let beforePosition = await dlmm.getPosition(positionKeypair.address);

      const minDeltaId =
        beforePosition.positionData.lowerBinId - dlmm.lbPair.activeId - 10;
      const maxDeltaId =
        beforePosition.positionData.upperBinId - dlmm.lbPair.activeId + 10;
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const favorXInActiveBin = false;

      const strategyParamBuilder =
        getLiquidityStrategyParameterBuilder(strategy);
      const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        dlmm.lbPair.binStep,
        favorXInActiveBin,
        dlmm.lbPair.activeId,
        strategyParamBuilder,
      );

      // Rebalance
      const { simulationResult, rebalancePosition } =
        await dlmm.simulateRebalancePosition(
          positionKeypair.address,
          beforePosition.positionData,
          true,
          true,
          [
            {
              x0,
              y0,
              deltaX,
              deltaY,
              maxDeltaId,
              minDeltaId,
              favorXInActiveBin,
            },
          ],
          [
            {
              minBinId: beforePosition.positionData.lowerBinId,
              maxBinId: beforePosition.positionData.upperBinId,
              bps: BASIS_POINT_MAX,
            },
          ],
        );

      const beforePositionLamports = getAccountLamports(
        positionKeypair.address,
      );

      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(
          { simulationResult, rebalancePosition },
          0,
          adminKeypair,
        );

      await Promise.all(
        initBinArrayInstructions.map((ix) =>
          sendTransaction(svm, [ix], adminKeypair),
        ),
      );

      await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

      const afterPositionLamports = getAccountLamports(positionKeypair.address);

      const afterPosition = await dlmm.getPosition(positionKeypair.address);

      assertEqRebalanceSimulationWithActualResult(
        rebalancePosition,
        afterPosition,
      );

      const rentalChanges = afterPositionLamports - beforePositionLamports;

      expect(rentalChanges.toString()).toBe(
        simulationResult.rentalCostLamports.toString(),
      );

      const [beforeWidth, afterWidth] = getBeforeAfterPositionWidth(
        beforePosition,
        afterPosition,
      );

      expect(afterWidth).toBeGreaterThan(beforeWidth);

      // Clean up
      await dlmm
        .simulateRebalancePosition(
          positionKeypair.address,
          afterPosition.positionData,
          true,
          true,
          [],
          [
            {
              minBinId: afterPosition.positionData.lowerBinId,
              maxBinId: afterPosition.positionData.upperBinId,
              bps: BASIS_POINT_MAX,
            },
          ],
        )
        .then(async ({ rebalancePosition, simulationResult }) => {
          const { initBinArrayInstructions: _, rebalancePositionInstruction } =
            await dlmm.rebalancePosition(
              { rebalancePosition, simulationResult },
              0,
              adminKeypair,
            );

          return sendTransaction(
            svm,
            rebalancePositionInstruction,
            adminKeypair,
          );
        });

      await dlmm.refetchStates();
    }
  });
});

describe("Rebalance with strategy", () => {
  it("Balanced strategy", async () => {});
});

function getBeforeAfterPositionWidth(
  beforePosition: LbPosition,
  afterPosition: LbPosition,
) {
  const beforeWidth =
    beforePosition.positionData.upperBinId -
    beforePosition.positionData.lowerBinId +
    1;
  const afterWidth =
    afterPosition.positionData.upperBinId -
    afterPosition.positionData.lowerBinId +
    1;

  return [beforeWidth, afterWidth];
}
