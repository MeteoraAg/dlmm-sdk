import { randomInt } from "crypto";
import { generateKeyPairSigner, lamports, type Address } from "@solana/kit";
import { assertAccountExists } from "@solana/kit";
import {
  getTransferSolInstructionDataDecoder,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";
import {
  findAssociatedTokenPda,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import {
  BASIS_POINT_MAX,
  BIN_ARRAY_BITMAP_FEE,
  BIN_ARRAY_BITMAP_FEE_BN,
  BIN_ARRAY_FEE_BN,
  ConcreteFunctionType,
  LBCLMM_PROGRAM_IDS,
  NATIVE_MINT,
} from "../src/constants";
import IDL from "../src/idl/dlmm.json";
import {
  binIdToBinArrayIndex,
  deriveBinArray,
  deriveBinArrayBitmapExtension,
  deriveLbPairWithPresetParamWithIndexKey,
  derivePresetParameterWithIndex,
  deriveTokenBadge,
} from "../src/helpers";
import {
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
} from "../src/math";
import { DLMM } from "../src/dlmm";
import { quoteBinArrayAccountsRentalCost } from "../src/services/rebalance";
import {
  LbPosition,
  REBALANCE_POSITION_PADDING,
  StrategyType,
} from "../src/types";
import {
  fetchMaybePresetParameter2,
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializePresetParameterInstruction,
  getInitializeTokenBadgeInstruction,
  getLbPairDecoder,
  getLbPairEncoder,
  getPositionV2Decoder,
  getPositionV2Encoder,
} from "../src/generated";
import {
  assertEqRebalanceSimulationWithActualResult,
  createWhitelistOperator,
  OperatorPermission,
  swap,
} from "./helper";
import {
  advanceTimeBy,
  createAndFundWallet,
  createMint,
  createSvmRpc,
  createToken2022Mint,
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

function getAccountOwner(address: Address) {
  const account = svm.getAccount(address);
  assertAccountExists(account);
  return account.programAddress;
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

  async function createPositionWithSpot(
    dlmm: DLMM,
    lowerBinId: number,
    upperBinId: number,
    amount: bigint,
  ) {
    const positionKeypair = await generateKeyPairSigner();
    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      user: adminKeypair,
      minBinId: lowerBinId,
      maxBinId: upperBinId,
    });
    await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

    const addLiquidityTx = await dlmm.addLiquidityByStrategy({
      positionPubKey: positionKeypair.address,
      totalXAmount: amount,
      totalYAmount: amount,
      strategy: {
        strategyType: StrategyType.Spot,
        minBinId: lowerBinId,
        maxBinId: upperBinId,
      },
      user: adminKeypair,
      slippage: 100,
    });
    await sendTransaction(svm, addLiquidityTx.instructions, adminKeypair);
    return positionKeypair.address;
  }

  async function createPool(mintX: Address, mintY: Address, activeId: number) {
    const rawTx = await DLMM.createLbPair2(
      rpc,
      adminKeypair,
      mintX,
      mintY,
      presetParamPda2,
      activeId,
      { cluster: "localhost" },
    );
    await sendTransaction(svm, rawTx.instructions, adminKeypair);
    const [pair] = await deriveLbPairWithPresetParamWithIndexKey(
      presetParamPda2,
      mintX,
      mintY,
      programId,
    );
    return DLMM.create(rpc, pair, { cluster: "localhost" });
  }

  it("Quote the rebalance rent without charging accounts that already exist", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 10,
      activeId + 10,
      1_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
      10_000_000n,
      10_000_000n,
      130,
      150,
      dlmm.lbPair.binStep,
      false,
      activeId,
      getLiquidityStrategyParameterBuilder(StrategyType.Spot),
    );
    const deposit = {
      x0,
      y0,
      deltaX,
      deltaY,
      minDeltaId: 130,
      maxDeltaId: 150,
      favorXInActiveBin: false,
    };

    const quote = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [],
    );
    expect(quote.binArrayCount).toBe(2);
    // The bin array of the position holds the first bins of the gap to the deposit
    expect(quote.binArrayExistence.size).toBe(1);

    const { initBinArrayInstructions } = await dlmm.rebalancePosition(
      quote,
      0,
      adminKeypair,
    );
    await sendTransaction(
      svm,
      initBinArrayInstructions.slice(0, 1),
      adminKeypair,
    );

    const requote = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [],
    );
    expect(requote.binArrayCount).toBe(1);
    expect(requote.binArrayExistence.size).toBe(2);

    const [bitmap] = await deriveBinArrayBitmapExtension(
      lbPairPubkey,
      programId,
    );
    const farDeposit = {
      ...deposit,
      minDeltaId: 40000,
      maxDeltaId: 40000,
      x0: 1n,
      y0: 0n,
      deltaX: 0n,
      deltaY: 0n,
    };
    const quoteBitmap = () =>
      quoteBinArrayAccountsRentalCost(
        dlmm,
        [
          {
            ...farDeposit,
            bitFlag: 0,
            favorXInActiveId: false,
            padding: REBALANCE_POSITION_PADDING,
          },
        ],
        [],
        activeId,
        [],
      );
    expect((await quoteBitmap()).bitmapExtensionCost).toBe(
      BIN_ARRAY_BITMAP_FEE,
    );

    await sendTransaction(
      svm,
      [
        getInitializeBinArrayBitmapExtensionInstruction(
          {
            binArrayBitmapExtension: bitmap,
            funder: adminKeypair,
            lbPair: lbPairPubkey,
          },
          { programAddress: programId },
        ),
      ],
      adminKeypair,
    );
    expect((await quoteBitmap()).bitmapExtensionCost).toBe(0);
  });

  it("Bin array and bitmap extension fee constants equal the rent of the accounts", () => {
    expect(BIN_ARRAY_FEE_BN).toBe(svm.minimumBalanceForRentExemption(10136n));
    expect(BIN_ARRAY_BITMAP_FEE_BN).toBe(
      svm.minimumBalanceForRentExemption(1576n),
    );
  });

  it("Rebalance a position with the pool reward claimed", async () => {
    const rewardMint = await createMint(svm, adminKeypair, 6);
    await mintTo(
      svm,
      adminKeypair,
      rewardMint,
      adminKeypair,
      lbPairPubkey,
      10n ** 12n,
    );
    const [rewardVault] = await findAssociatedTokenPda({
      mint: rewardMint,
      owner: lbPairPubkey,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    const now = svm.getClock().unixTimestamp;
    const pairAccount = svm.getAccount(lbPairPubkey);
    assertAccountExists(pairAccount);
    const pairState = getLbPairDecoder().decode(pairAccount.data);
    const rewardDuration = 86_400n;
    svm.setAccount({
      ...pairAccount,
      data: new Uint8Array(
        getLbPairEncoder().encode({
          ...pairState,
          parameters: { ...pairState.parameters, functionType: 1 },
          rewardInfos: [
            {
              mint: rewardMint,
              vault: rewardVault,
              funder: adminKeypair.address,
              rewardDuration,
              rewardDurationEnd: now + rewardDuration,
              rewardRate: (1_000_000_000n << 64n) / rewardDuration,
              lastUpdateTime: now,
              cumulativeSecondsWithEmptyLiquidityReward: 0n,
            },
            pairState.rewardInfos[1],
          ],
        }),
      ),
    });
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });

    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 10,
      activeId + 10,
      100_000_000n,
    );
    advanceTimeBy(svm, 3600);
    await dlmm.refetchStates();

    const { positionData } = await dlmm.getPosition(position);
    const simulation = await dlmm.simulateRebalancePositionWithBalancedStrategy(
      position,
      positionData,
      StrategyType.Spot,
      0n,
      0n,
      0,
      0,
    );
    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(simulation, 0, adminKeypair);
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }

    const [userRewardAta] = await findAssociatedTokenPda({
      mint: rewardMint,
      owner: adminKeypair.address,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

    const claimed = getBalance(svm, userRewardAta);
    expect(claimed).toBeGreaterThan(0n);
    expect(simulation.simulationResult.rewardAmountsClaimed[0]).toBe(claimed);
  });

  it("Balanced strategy does not claim the fee of a position owned by another fee owner", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 10,
      activeId + 10,
      100_000_000n,
    );
    const positionAccount = svm.getAccount(position);
    assertAccountExists(positionAccount);
    const data = new Uint8Array(positionAccount.data);
    data.set(
      getPositionV2Encoder().encode({
        ...getPositionV2Decoder().decode(data),
        feeOwner: (await generateKeyPairSigner()).address,
      }),
      0,
    );
    svm.setAccount({ ...positionAccount, data });

    const { positionData } = await dlmm.getPosition(position);
    const simulation = await dlmm.simulateRebalancePositionWithBalancedStrategy(
      position,
      positionData,
      StrategyType.Spot,
      0n,
      0n,
      0,
      0,
    );
    expect(simulation.rebalancePosition.shouldClaimFee).toBe(false);

    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(simulation, 0, adminKeypair);
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);
  });

  it("Balanced curve strategy puts the token X of a 4 bin position into the single ask bin", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 2,
      activeId + 1,
      100_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    const simulation = await dlmm.simulateRebalancePositionWithBalancedStrategy(
      position,
      positionData,
      StrategyType.Curve,
      0n,
      0n,
      0,
      0,
    );

    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(simulation, 0, adminKeypair);
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

    const after = await dlmm.getPosition(position);
    const binsWithX = after.positionData.positionBinData
      .filter((bin) => BigInt(bin.positionXAmount) > 0n)
      .map((bin) => bin.binId);
    expect(binsWithX).toEqual([activeId + 1]);
  });

  it("Rebalance rejects a negative active bin slippage", async () => {
    const dlmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 10,
      activeId + 10,
      100_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    const simulation = await dlmm.simulateRebalancePositionWithBalancedStrategy(
      position,
      positionData,
      StrategyType.Spot,
      0n,
      0n,
      0,
      0,
    );

    await expect(
      dlmm.rebalancePosition(simulation, -100, adminKeypair),
    ).rejects.toThrow("expected number to be in the range [0, 65535]");
  }, 10_000);

  it("Rebalance slippage arguments account for the token 2022 transfer fee", async () => {
    const badgeOperator = await generateKeyPairSigner();
    svm.airdrop(badgeOperator.address, lamports(10n * LAMPORTS_PER_SOL));
    const operatorPda = await createWhitelistOperator(
      svm,
      adminKeypair,
      badgeOperator.address,
      [OperatorPermission.InitializeTokenBadge],
      programId,
    );
    const feeMint = await createToken2022Mint(
      svm,
      adminKeypair,
      [
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: 500,
          maximumFee: 10n ** 18n,
        },
      ],
      6,
    );
    const [tokenBadge] = await deriveTokenBadge(feeMint, programId);
    await sendTransaction(
      svm,
      [
        getInitializeTokenBadgeInstruction(
          {
            tokenBadge,
            signer: badgeOperator,
            systemProgram: SYSTEM_PROGRAM_ADDRESS,
            tokenMint: feeMint,
            operator: operatorPda,
            payer: badgeOperator,
          },
          { programAddress: programId },
        ),
      ],
      badgeOperator,
    );
    await mintTo(
      svm,
      adminKeypair,
      feeMint,
      adminKeypair,
      adminKeypair.address,
      10n ** 15n,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    const dlmm = await createPool(feeMint, USDC, DEFAULT_ACTIVE_ID);

    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 10,
      activeId + 10,
      100_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    const spot = getLiquidityStrategyParameterBuilder(StrategyType.Spot);
    const deposit = {
      ...buildLiquidityStrategyParameters(
        10_000_000n,
        10_000_000n,
        -5,
        5,
        dlmm.lbPair.binStep,
        false,
        activeId,
        spot,
      ),
      minDeltaId: -5,
      maxDeltaId: 5,
      favorXInActiveBin: false,
    };
    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [
        {
          minBinId: positionData.lowerBinId,
          maxBinId: positionData.upperBinId,
          bps: BASIS_POINT_MAX / 2,
        },
      ],
    );
    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(simulation, 0, adminKeypair, undefined, 0);
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);
  });

  it("Rebalance when the active bin moves within the active bin slippage", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    await createPositionWithSpot(
      dlmm,
      activeId - 20,
      activeId + 20,
      10_000_000_000n,
    );
    const positionKeypair = await generateKeyPairSigner();
    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      user: adminKeypair,
      minBinId: activeId - 30,
      maxBinId: activeId + 30,
    });
    await sendTransaction(svm, initPositionTx.instructions, adminKeypair);
    const position = positionKeypair.address;
    const { positionData } = await dlmm.getPosition(position);
    const spot = getLiquidityStrategyParameterBuilder(StrategyType.Spot);
    const deposit = {
      ...buildLiquidityStrategyParameters(
        1_000_000_000n,
        0n,
        1,
        10,
        dlmm.lbPair.binStep,
        false,
        activeId,
        spot,
      ),
      minDeltaId: 1,
      maxDeltaId: 10,
      favorXInActiveBin: false,
    };
    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [],
    );

    const trader = await createAndFundWallet(svm);
    await swap(svm, true, 1_500_000_000n, dlmm, trader);
    await dlmm.refetchStates();
    expect(dlmm.lbPair.activeId).toBeLessThan(activeId);

    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(simulation, 10, adminKeypair, undefined, 10);
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);
  });

  it("Rebalance neither creates nor passes missing bin arrays that only the active bin slippage reaches", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    await createPositionWithSpot(
      dlmm,
      activeId - 20,
      activeId + 20,
      10_000_000_000n,
    );
    const positionKeypair = await generateKeyPairSigner();
    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      user: adminKeypair,
      minBinId: activeId - 30,
      maxBinId: activeId + 30,
    });
    await sendTransaction(svm, initPositionTx.instructions, adminKeypair);
    const position = positionKeypair.address;
    const { positionData } = await dlmm.getPosition(position);
    const spot = getLiquidityStrategyParameterBuilder(StrategyType.Spot);
    const deposit = {
      ...buildLiquidityStrategyParameters(
        1_000_000_000n,
        0n,
        1,
        10,
        dlmm.lbPair.binStep,
        false,
        activeId,
        spot,
      ),
      minDeltaId: 1,
      maxDeltaId: 10,
      favorXInActiveBin: false,
    };
    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [],
    );

    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(simulation, 70, adminKeypair);
    const windowOnly = await Promise.all(
      [-1n, 1n].map(
        async (index) =>
          (await deriveBinArray(dlmm.pubkey, index, programId))[0],
      ),
    );
    const addresses = [
      ...initBinArrayInstructions,
      ...rebalancePositionInstruction,
    ].flatMap((ix) => (ix.accounts ?? []).map((account) => account.address));
    for (const address of windowOnly) {
      expect(addresses).not.toContain(address);
    }

    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);
    for (const address of windowOnly) {
      expect(svm.getAccount(address).exists).toBe(false);
    }
  });

  it("Rebalance initializes a bin array whose address only holds lamports", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    await createPositionWithSpot(
      dlmm,
      activeId - 20,
      activeId + 20,
      10_000_000_000n,
    );
    const positionKeypair = await generateKeyPairSigner();
    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      user: adminKeypair,
      minBinId: activeId - 30,
      maxBinId: activeId + 30,
    });
    await sendTransaction(svm, initPositionTx.instructions, adminKeypair);
    const position = positionKeypair.address;
    const { positionData } = await dlmm.getPosition(position);
    const deposit = {
      ...buildLiquidityStrategyParameters(
        1_000_000_000n,
        0n,
        100,
        110,
        dlmm.lbPair.binStep,
        false,
        activeId,
        getLiquidityStrategyParameterBuilder(StrategyType.Spot),
      ),
      minDeltaId: 100,
      maxDeltaId: 110,
      favorXInActiveBin: false,
    };
    const [binArray] = await deriveBinArray(
      dlmm.pubkey,
      binIdToBinArrayIndex(activeId + 100),
      programId,
    );
    svm.airdrop(binArray, lamports(LAMPORTS_PER_SOL));
    expect(getAccountOwner(binArray)).toBe(SYSTEM_PROGRAM_ADDRESS);

    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [],
    );
    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(simulation, 0, adminKeypair);
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

    expect(getAccountOwner(binArray)).toBe(programId);
  });

  it("Simulate a rebalance that withdraws everything and deposits more than 100 bin arrays away", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 10,
      activeId + 10,
      1_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    const minDeltaId = 8000;
    const maxDeltaId = 8010;
    const deposit = {
      ...buildLiquidityStrategyParameters(
        1_000_000n,
        0n,
        minDeltaId,
        maxDeltaId,
        dlmm.lbPair.binStep,
        false,
        activeId,
        getLiquidityStrategyParameterBuilder(StrategyType.Spot),
      ),
      minDeltaId,
      maxDeltaId,
      favorXInActiveBin: false,
    };

    const { rebalancePosition } = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [
        {
          minBinId: positionData.lowerBinId,
          maxBinId: positionData.upperBinId,
          bps: BASIS_POINT_MAX,
        },
      ],
    );
    expect(rebalancePosition.lowerBinId).toBe(activeId + minDeltaId);
    expect(rebalancePosition.upperBinId).toBe(activeId + maxDeltaId);
  });

  it("Rebalance wraps enough SOL when the active bin falls and the max deposit is unbounded", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    await createPositionWithSpot(
      dlmm,
      activeId - 20,
      activeId + 20,
      10_000_000_000n,
    );
    const positionKeypair = await generateKeyPairSigner();
    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      user: adminKeypair,
      minBinId: activeId - 30,
      maxBinId: activeId + 30,
    });
    await sendTransaction(svm, initPositionTx.instructions, adminKeypair);
    const position = positionKeypair.address;
    const { positionData } = await dlmm.getPosition(position);
    const spot = getLiquidityStrategyParameterBuilder(StrategyType.Spot);
    const deposit = {
      ...buildLiquidityStrategyParameters(
        1_000_000_000n,
        0n,
        1,
        10,
        dlmm.lbPair.binStep,
        false,
        activeId,
        spot,
      ),
      minDeltaId: 1,
      maxDeltaId: 10,
      favorXInActiveBin: false,
    };
    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [],
    );

    const trader = await createAndFundWallet(svm);
    await swap(svm, true, 1_500_000_000n, dlmm, trader);
    await dlmm.refetchStates();
    expect(dlmm.lbPair.activeId).toBeLessThan(activeId);

    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(
        simulation,
        10,
        adminKeypair,
        undefined,
        100,
      );
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);
  });

  it("Rebalance wraps only the SOL the withdrawal does not cover when the max deposit is unbounded", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 20,
      activeId + 20,
      10_000_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    const spot = getLiquidityStrategyParameterBuilder(StrategyType.Spot);
    const deposit = {
      ...buildLiquidityStrategyParameters(
        12_000_000_000n,
        0n,
        1,
        10,
        dlmm.lbPair.binStep,
        false,
        activeId,
        spot,
      ),
      minDeltaId: 1,
      maxDeltaId: 10,
      favorXInActiveBin: false,
    };
    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [deposit],
      [
        {
          minBinId: activeId + 1,
          maxBinId: activeId + 20,
          bps: BASIS_POINT_MAX,
        },
      ],
    );
    const { actualAmountXDeposited, amountXDeposited } =
      simulation.simulationResult;
    expect(actualAmountXDeposited).toBeGreaterThan(0n);
    expect(actualAmountXDeposited).toBeLessThan(amountXDeposited);

    const wrappedAmount = async (maxActiveBinSlippage: number) => {
      const built = await dlmm.rebalancePosition(
        simulation,
        maxActiveBinSlippage,
        adminKeypair,
      );
      const transfer = built.rebalancePositionInstruction.find(
        (ix) => ix.programAddress === SYSTEM_PROGRAM_ADDRESS,
      )!;
      return {
        built,
        amount: getTransferSolInstructionDataDecoder().decode(transfer.data!)
          .amount,
      };
    };
    expect((await wrappedAmount(0)).amount).toBe(actualAmountXDeposited);

    const trader = await createAndFundWallet(svm);
    await swap(svm, true, 1_500_000_000n, dlmm, trader);
    await dlmm.refetchStates();
    expect(dlmm.lbPair.activeId).toBeLessThan(activeId);

    const { built, amount } = await wrappedAmount(10);
    expect(amount).toBeGreaterThan(actualAmountXDeposited);
    expect(amount).toBeLessThan(amountXDeposited);
    for (const ix of built.initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(
      svm,
      built.rebalancePositionInstruction,
      adminKeypair,
    );
  });

  it("Rebalance resolves an open withdraw bound with the active bin when it runs", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 20,
      activeId + 20,
      10_000_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [],
      [
        {
          minBinId: null,
          maxBinId: activeId + 10,
          bps: BASIS_POINT_MAX,
        },
      ],
    );
    expect(simulation.simulationResult.withdrawParams[0].minBinId).toBeNull();

    await swap(svm, false, 1_500_000_000n, dlmm, adminKeypair);
    await dlmm.refetchStates();
    const movedActiveId = dlmm.lbPair.activeId;
    expect(movedActiveId).toBeGreaterThan(activeId);

    const { rebalancePositionInstruction } = await dlmm.rebalancePosition(
      simulation,
      10,
      adminKeypair,
    );
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

    const after = await dlmm.getPosition(position);
    for (const bin of after.positionData.positionBinData) {
      const emptied = bin.binId >= movedActiveId && bin.binId <= activeId + 10;
      expect(bin.positionLiquidity === "0").toBe(emptied);
    }
  });

  it("Rebalance rejects a withdraw with both bounds open", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    const position = await createPositionWithSpot(
      dlmm,
      activeId - 20,
      activeId + 20,
      10_000_000_000n,
    );
    const { positionData } = await dlmm.getPosition(position);
    await expect(
      dlmm.simulateRebalancePosition(
        position,
        positionData,
        true,
        true,
        [],
        [{ minBinId: null, maxBinId: null, bps: BASIS_POINT_MAX }],
      ),
    ).rejects.toBe("Invalid minBinId or maxBinId");
  });

  it("Rebalance passes the existing bin arrays that a remove with open ends can reach", async () => {
    const dlmm = await createPool(NATIVE_MINT, USDC, 30);
    const activeId = dlmm.lbPair.activeId;
    const [lowerBinId, upperBinId] = [activeId - 20, activeId + 20];
    const position = await createPositionWithSpot(
      dlmm,
      lowerBinId,
      upperBinId,
      10_000_000_000n,
    );
    await createPositionWithSpot(dlmm, 80, 90, 1_000_000n);
    const nextBinArray = (await deriveBinArray(dlmm.pubkey, 1n, programId))[0];
    expect(svm.getAccount(nextBinArray).exists).toBe(true);

    const { positionData } = await dlmm.getPosition(position);
    const simulation = await dlmm.simulateRebalancePosition(
      position,
      positionData,
      true,
      true,
      [],
      [{ minBinId: activeId, maxBinId: null, bps: BASIS_POINT_MAX }],
    );

    const { rebalancePositionInstruction } = await dlmm.rebalancePosition(
      simulation,
      40,
      adminKeypair,
    );
    const addresses = rebalancePositionInstruction.flatMap((ix) =>
      (ix.accounts ?? []).map((account) => account.address),
    );
    expect(addresses).toContain(nextBinArray);
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);
  });
});

describe("Rebalance simulation matches the program", () => {
  const opt = { cluster: "localhost" as const };

  async function createPool(protocolShare: number, collectFeeMode: number) {
    const [X, Y] = [
      await createMint(svm, adminKeypair, btcDecimal),
      await createMint(svm, adminKeypair, usdcDecimal),
    ];
    for (const mint of [X, Y]) {
      await getOrCreateAssociatedTokenAccount(
        svm,
        adminKeypair,
        mint,
        adminKeypair.address,
      );
      await mintTo(
        svm,
        adminKeypair,
        mint,
        adminKeypair,
        adminKeypair.address,
        10n ** 15n,
      );
    }

    const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc, opt);
    const index = presetParameter2.length + 1000 + randomInt(30000);
    const [preset] = await derivePresetParameterWithIndex(index, programId);
    const operatorPda = await createWhitelistOperator(
      svm,
      adminKeypair,
      operatorKeypair.address,
      [OperatorPermission.InitializePresetParameter],
      programId,
    );
    await sendTransaction(
      svm,
      [
        getInitializePresetParameterInstruction(
          {
            signer: operatorKeypair,
            presetParameter: preset,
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
              protocolShare,
              maxVolatilityAccumulator: 350000,
              baseFeePowerFactor: 0,
              collectFeeMode,
            },
          },
          { programAddress: programId },
        ),
      ],
      operatorKeypair,
    );

    const tx = await DLMM.createLbPair2(
      rpc,
      adminKeypair,
      X,
      Y,
      preset,
      DEFAULT_ACTIVE_ID,
      opt,
    );
    await sendTransaction(svm, tx.instructions, adminKeypair);
    const [pair] = await deriveLbPairWithPresetParamWithIndexKey(
      preset,
      X,
      Y,
      programId,
    );
    return DLMM.create(rpc, pair, opt);
  }

  async function createPosition(
    dlmm: DLMM,
    minBinId: number,
    maxBinId: number,
  ) {
    const positionKeypair = await generateKeyPairSigner();
    const tx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      user: adminKeypair,
      minBinId,
      maxBinId,
    });
    await sendTransaction(svm, tx.instructions, adminKeypair);
    return positionKeypair.address;
  }

  function spotDeposit(
    dlmm: DLMM,
    amountX: bigint,
    amountY: bigint,
    minDeltaId: number,
    maxDeltaId: number,
  ) {
    const favorXInActiveBin = false;
    return {
      ...buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        dlmm.lbPair.binStep,
        favorXInActiveBin,
        dlmm.lbPair.activeId,
        getLiquidityStrategyParameterBuilder(StrategyType.Spot),
      ),
      minDeltaId,
      maxDeltaId,
      favorXInActiveBin,
    };
  }

  async function rebalance(
    dlmm: DLMM,
    positionAddress: Address,
    deposits: ReturnType<typeof spotDeposit>[],
    withdraws: { minBinId: number; maxBinId: number; bps: number }[],
  ) {
    const lamportsBefore = getAccountLamports(positionAddress);
    const before = await dlmm.getPosition(positionAddress);
    const { simulationResult, rebalancePosition } =
      await dlmm.simulateRebalancePosition(
        positionAddress,
        before.positionData,
        true,
        true,
        deposits,
        withdraws,
      );
    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(
        { simulationResult, rebalancePosition },
        0,
        adminKeypair,
      );
    for (const ix of initBinArrayInstructions) {
      await sendTransaction(svm, [ix], adminKeypair);
    }
    await sendTransaction(svm, rebalancePositionInstruction, adminKeypair);

    const after = await dlmm.getPosition(positionAddress);
    assertEqRebalanceSimulationWithActualResult(rebalancePosition, after);
    expect(
      (getAccountLamports(positionAddress) - lamportsBefore).toString(),
    ).toBe(simulationResult.rentalCostLamports.toString());

    return { before, after, rebalancePosition };
  }

  beforeAll(() => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);
    svm.airdrop(operatorKeypair.address, lamports(10n * LAMPORTS_PER_SOL));
  });

  it.each([
    [0, 0],
    [2000, 0],
    [2000, 1],
  ])(
    "Deposit into a partially filled active bin with protocol share %i and collect fee mode %i",
    async (protocolShare, collectFeeMode) => {
      let dlmm = await createPool(protocolShare, collectFeeMode);
      const activeId = dlmm.lbPair.activeId;

      const seed = await createPosition(dlmm, activeId - 10, activeId + 10);
      await rebalance(
        dlmm,
        seed,
        [spotDeposit(dlmm, 1_000_000_000n, 1_000_000_000n, -10, 10)],
        [],
      );
      await swap(svm, true, 20_000_000n, dlmm, adminKeypair);
      dlmm = await DLMM.create(rpc, dlmm.pubkey, opt);

      const position = await createPosition(
        dlmm,
        dlmm.lbPair.activeId - 30,
        dlmm.lbPair.activeId + 30,
      );
      const { after } = await rebalance(
        dlmm,
        position,
        [spotDeposit(dlmm, 10_000_000n, 10_000_000n, -5, 5)],
        [],
      );

      const activeBin = after.positionData.positionBinData.find(
        (bin) => bin.binId === dlmm.lbPair.activeId,
      );
      expect(BigInt(activeBin.positionXAmount)).toBeGreaterThan(0n);
      expect(BigInt(activeBin.positionYAmount)).toBeGreaterThan(0n);
    },
  );

  it("Withdraw only rebalance shrinks the position", async () => {
    const dlmm = await createPool(0, 0);
    const activeId = dlmm.lbPair.activeId;

    const position = await createPosition(dlmm, activeId - 30, activeId + 30);
    await rebalance(
      dlmm,
      position,
      [spotDeposit(dlmm, 100_000_000n, 100_000_000n, -50, 50)],
      [],
    );

    const { before, after } = await rebalance(
      dlmm,
      position,
      [],
      [
        {
          minBinId: activeId - 50,
          maxBinId: activeId - 1,
          bps: BASIS_POINT_MAX,
        },
      ],
    );
    expect(after.positionData.lowerBinId).toBe(activeId);
    expect(after.positionData.upperBinId).toBe(before.positionData.upperBinId);
  });

  it("Claims fees on bins that are only deposited into", async () => {
    let dlmm = await createPool(0, 0);
    const activeId = dlmm.lbPair.activeId;

    const position = await createPosition(dlmm, activeId - 10, activeId + 10);
    await rebalance(
      dlmm,
      position,
      [spotDeposit(dlmm, 1_000_000_000n, 1_000_000_000n, -10, 10)],
      [],
    );
    await swap(svm, true, 50_000_000n, dlmm, adminKeypair);
    await swap(svm, false, 50_000_000n, dlmm, adminKeypair);
    dlmm = await DLMM.create(rpc, dlmm.pubkey, opt);

    const { before } = await rebalance(
      dlmm,
      position,
      [spotDeposit(dlmm, 10_000_000n, 10_000_000n, -3, 3)],
      [],
    );
    expect(
      before.positionData.positionBinData.some(
        (bin) => BigInt(bin.positionFeeXAmount) > 0n,
      ),
    ).toBe(true);
  });

  it("Deposit strictly right of an empty position", async () => {
    const dlmm = await createPool(0, 0);
    const activeId = dlmm.lbPair.activeId;

    const position = await createPosition(dlmm, activeId - 30, activeId + 30);
    const { after } = await rebalance(
      dlmm,
      position,
      [spotDeposit(dlmm, 10_000_000n, 0n, 40, 45)],
      [],
    );
    expect(after.positionData.lowerBinId).toBe(activeId + 40);
    expect(after.positionData.upperBinId).toBe(activeId + 45);
  });

  it("Deposit into bins outside the position that other positions already hold", async () => {
    let dlmm = await createPool(0, 0);
    const activeId = dlmm.lbPair.activeId;

    const seed = await createPosition(dlmm, activeId - 10, activeId + 10);
    await rebalance(
      dlmm,
      seed,
      [spotDeposit(dlmm, 1_000_000_000n, 1_000_000_000n, -10, 10)],
      [],
    );
    await swap(svm, true, 600_000_000n, dlmm, adminKeypair);
    await swap(svm, false, 560_000_000n, dlmm, adminKeypair);
    dlmm = await DLMM.create(rpc, dlmm.pubkey, opt);

    const position = await createPosition(
      dlmm,
      dlmm.lbPair.activeId + 20,
      dlmm.lbPair.activeId + 89,
    );
    const { after, rebalancePosition } = await rebalance(
      dlmm,
      position,
      [spotDeposit(dlmm, 0n, 5_000_000n, -8, -2)],
      [],
    );
    expect(
      rebalancePosition.rebalancePositionBinData.map((bin) =>
        bin.liquidityShare.toString(),
      ),
    ).toEqual(
      after.positionData.positionBinData.map((bin) => bin.positionLiquidity),
    );

    const deposited = after.positionData.positionBinData.filter(
      (bin) => BigInt(bin.positionLiquidity) > 0n,
    );
    expect(deposited.length).toBe(7);
    expect(
      deposited.some(
        (bin) => BigInt(bin.binLiquidity) !== BigInt(bin.binYAmount) << 64n,
      ),
    ).toBe(true);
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
