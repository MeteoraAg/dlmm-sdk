import {
  address,
  AccountRole,
  appendTransactionMessageInstructions,
  assertAccountExists,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getArrayEncoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getStructEncoder,
  getU32Encoder,
  getU64Encoder,
  getTransactionSize,
  getU8Encoder,
  lamports,
  LEGACY_TRANSACTION_SIZE_LIMIT,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  findAssociatedTokenPda,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { randomInt } from "crypto";
import Decimal from "decimal.js";
import { FailedTransactionMetadata, type LiteSVM } from "litesvm";
import { DLMM } from "../src/dlmm";
import {
  BASIS_POINT_MAX,
  ConcreteFunctionType,
  DEFAULT_BIN_PER_POSITION,
  LBCLMM_PROGRAM_IDS,
  NATIVE_MINT,
  POSITION_MAX_LENGTH,
} from "../src/constants";
import {
  deriveCustomizablePermissionlessLbPair,
  deriveEventAuthority,
  deriveLbPairWithPresetParamWithIndexKey,
  derivePresetParameterWithIndex,
  deriveTokenBadge,
  wrapSOLInstruction,
  type Opt,
} from "../src/helpers";
import { toAmountsBothSideByStrategy } from "../src/math";
import { calculateTransferFeeExcludedAmount } from "../src/helpers";
import {
  ActivationType,
  BinAndAmount,
  MEMO_PROGRAM_ID,
  ResizeSide,
  StrategyType,
} from "../src/types";
import {
  getInitializePresetParameterInstruction,
  getInitializeTokenBadgeInstruction,
} from "../src/generated";
import {
  advanceSlotsBy,
  advanceTimeBy,
  createExtraAccountMetaListAndCounter,
  createSvmRpc,
  createToken2022Mint,
  getBalance,
  getOrCreateAssociatedTokenAccount,
  getTokenAccount,
  initializeSVM,
  LAMPORTS_PER_SOL,
  LOCAL_ADMIN_KEYPAIR,
  mintTo,
  sendTransaction,
  TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
} from "./helpers";
import {
  createWhitelistOperator,
  logLbPairLiquidities,
  OperatorPermission,
} from "./helper";

const adminKeypair = LOCAL_ADMIN_KEYPAIR;

const operatorKeypair = await generateKeyPairSigner();

const btcDecimal = 9;
const solDecimal = 9;

const BTCKeypair = await generateKeyPairSigner();

const BTC2022 = BTCKeypair.address;
const SOL = NATIVE_MINT;

const transferFeeBps = 500; // 5%
const maxFee = BigInt(100_000) * BigInt(10 ** btcDecimal);

let presetParameter2Key: Address;
let pairKey: Address;

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];

const nonExtendedPositionKeypair0 = await generateKeyPairSigner();
const nonExtendedPositionKeypair1 = await generateKeyPairSigner();

const extendedPositionKeypair0 = await generateKeyPairSigner();

const MAX_ALLOWED_LAMPORT_LOSS = 500;

const opt: Opt = {
  cluster: "localhost",
  skipSolWrappingOperation: true,
};

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

describe("SDK token2022 test", () => {
  // Token setup
  beforeAll(async () => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);

    svm.airdrop(adminKeypair.address, lamports(200n * LAMPORTS_PER_SOL));
    svm.airdrop(operatorKeypair.address, lamports(10n * LAMPORTS_PER_SOL));

    const userWsolAccount = await getOrCreateAssociatedTokenAccount(
      svm,
      adminKeypair,
      SOL,
      adminKeypair.address,
      TOKEN_PROGRAM_ADDRESS,
    );

    const wrapSolIx = wrapSOLInstruction(
      adminKeypair,
      userWsolAccount,
      BigInt(100) * BigInt(10 ** solDecimal),
    );

    await sendTransaction(svm, wrapSolIx, adminKeypair);

    await createToken2022Mint(
      svm,
      adminKeypair,
      [
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: transferFeeBps,
          maximumFee: maxFee,
        },
        {
          type: "TransferHook",
          programAddress: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
        },
      ],
      btcDecimal,
      BTCKeypair,
    );

    await createExtraAccountMetaListAndCounter(svm, adminKeypair, BTC2022);

    await mintTo(
      svm,
      adminKeypair,
      BTC2022,
      adminKeypair,
      adminKeypair.address,
      BigInt(1_000_000_000) * BigInt(10 ** btcDecimal),
      TOKEN_2022_PROGRAM_ADDRESS,
    );
  });

  // DLMM related setup
  beforeAll(async () => {
    const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc, opt);
    const idx = presetParameter2.length + randomInt(1000);

    [presetParameter2Key] = await derivePresetParameterWithIndex(
      idx,
      programAddress,
    );

    const operatorPda = await createWhitelistOperator(
      svm,
      adminKeypair,
      operatorKeypair.address,
      [
        OperatorPermission.InitializePresetParameter,
        OperatorPermission.InitializeTokenBadge,
      ],
      programAddress,
    );

    const initPresetParamIx = getInitializePresetParameterInstruction(
      {
        ix: {
          index: idx,
          binStep: 10,
          baseFactor: 10_000,
          concreteFunctionType: ConcreteFunctionType.LimitOrder,
          filterPeriod: 30,
          decayPeriod: 600,
          reductionFactor: 5000,
          variableFeeControl: 40000,
          protocolShare: 0,
          maxVolatilityAccumulator: 350000,
          baseFeePowerFactor: 1,
          collectFeeMode: 0,
        },
        presetParameter: presetParameter2Key,
        signer: operatorKeypair,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        operator: operatorPda,
        payer: operatorKeypair,
      },
      { programAddress },
    );

    await sendTransaction(svm, [initPresetParamIx], operatorKeypair);

    const [btcTokenBadge] = await deriveTokenBadge(BTC2022, programAddress);

    const initBtcTokenBadgeIx = getInitializeTokenBadgeInstruction(
      {
        tokenBadge: btcTokenBadge,
        signer: operatorKeypair,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        tokenMint: BTC2022,
        operator: operatorPda,
        payer: operatorKeypair,
      },
      { programAddress },
    );

    await sendTransaction(svm, [initBtcTokenBadgeIx], operatorKeypair);
  });

  it("getAllPresetParameters return created preset parameter 2", async () => {
    const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc, opt);

    expect(presetParameter2.length).toBeGreaterThan(0);
  });

  describe("Pair", () => {
    it("createLbPair2 with token 2022", async () => {
      const activeId = 0;

      const createLbPair2Tx = await DLMM.createLbPair2(
        rpc,
        adminKeypair,
        BTC2022,
        SOL,
        presetParameter2Key,
        activeId,
        opt,
      );

      await sendTransaction(svm, createLbPair2Tx.instructions, adminKeypair);

      [pairKey] = await deriveLbPairWithPresetParamWithIndexKey(
        presetParameter2Key,
        BTC2022,
        SOL,
        programAddress,
      );

      const dlmm = await DLMM.create(rpc, pairKey, opt);

      const feeInfo = dlmm.getFeeInfo();
      expect(feeInfo.baseFeeRatePercentage.toNumber()).toBe(1);
      expect(dlmm.lbPair.binStep).toBe(10);
    });

    it("createCustomizablePermissionlessLbPair2 with token 2022", async () => {
      const binStep = 1;
      const activeId = 0;
      const feeBps = 150;

      const createCustomizablePermissionlessLbPair2Tx =
        await DLMM.createCustomizablePermissionlessLbPair2(
          rpc,
          binStep,
          BTC2022,
          SOL,
          activeId,
          feeBps,
          ActivationType.Timestamp,
          false,
          adminKeypair,
          undefined,
          false,
          undefined,
          undefined,
          opt,
        );

      await sendTransaction(
        svm,
        createCustomizablePermissionlessLbPair2Tx.instructions,
        adminKeypair,
      );

      const [pairKey] = await deriveCustomizablePermissionlessLbPair(
        BTC2022,
        SOL,
        programAddress,
      );

      const dlmm = await DLMM.create(rpc, pairKey, opt);

      const feeInfo = dlmm.getFeeInfo();
      expect(feeInfo.baseFeeRatePercentage.toNumber()).toBe(1.5);
      expect(feeInfo.protocolFeePercentage.toNumber()).toBe(20);
    });

    it("getPairPubkeyIfExists return pair permissionless pair pubkey", async () => {
      const dlmm = await DLMM.create(rpc, pairKey, opt);

      const pairPubkey = await DLMM.getPairPubkeyIfExists(
        rpc,
        dlmm.lbPair.tokenXMint,
        dlmm.lbPair.tokenYMint,
        dlmm.lbPair.binStep,
        dlmm.lbPair.parameters.baseFactor,
        dlmm.lbPair.parameters.baseFeePowerFactor,
        undefined,
        undefined,
        opt,
      );

      expect(pairPubkey).toBe(pairKey);
    });

    it("createMultiple works", async () => {
      const lbPairs = await DLMM.getLbPairs(rpc, opt);

      const dlmms = await DLMM.createMultiple(
        rpc,
        lbPairs.map((x) => x.publicKey),
        opt,
      );

      for (let i = 0; i < lbPairs.length; i++) {
        const dlmm = dlmms[i];
        const lbPair = lbPairs[i];

        expect(dlmm.pubkey).toBe(lbPair.publicKey);
        expect(dlmm.tokenX.publicKey).toBe(lbPair.account.tokenXMint);
        expect(dlmm.tokenY.publicKey).toBe(lbPair.account.tokenYMint);
      }
    });
  });

  describe("Empty position management", () => {
    it("createEmptyPosition", async () => {
      const dlmm = await DLMM.create(rpc, pairKey, opt);

      const minBinId = -30;
      const maxBinId = 30;

      const createPositionAndBinArraysTx = await dlmm.createEmptyPosition({
        positionPubKey: nonExtendedPositionKeypair0,
        minBinId,
        maxBinId,
        user: adminKeypair,
      });

      await sendTransaction(
        svm,
        createPositionAndBinArraysTx.instructions,
        adminKeypair,
      );

      const position = await dlmm.getPosition(
        nonExtendedPositionKeypair0.address,
      );
      expect(position.publicKey).toBe(nonExtendedPositionKeypair0.address);

      const { positionData } = position;
      expect(positionData.lowerBinId).toBe(minBinId);
      expect(positionData.upperBinId).toBe(maxBinId);

      const binCount = maxBinId - minBinId + 1;
      expect(positionData.positionBinData.length).toBe(binCount);
    });

    it("createExtendedEmptyPosition", async () => {
      const positionKp = await generateKeyPairSigner();
      const dlmm = await DLMM.create(rpc, pairKey, opt);

      const minBinId = -30;
      const maxBinId = minBinId + 1400 - 1;

      const createAndExtendPositionTx = await dlmm.createExtendedEmptyPosition(
        minBinId,
        maxBinId,
        positionKp,
        adminKeypair,
      );

      await sendTransaction(
        svm,
        createAndExtendPositionTx.instructions,
        adminKeypair,
      );

      const position = await dlmm.getPosition(positionKp.address);
      expect(position.publicKey).toBe(positionKp.address);

      const { positionData } = position;
      expect(positionData.lowerBinId).toBe(minBinId);
      expect(positionData.upperBinId).toBe(maxBinId);

      const binCount = maxBinId - minBinId + 1;
      expect(positionData.positionBinData.length).toBe(binCount);
    });

    it("quote extend position", async () => {
      const dlmm = await DLMM.create(rpc, pairKey, opt);

      const minBinId = dlmm.lbPair.activeId - Number(POSITION_MAX_LENGTH) / 2;
      const maxBinId = minBinId + Number(DEFAULT_BIN_PER_POSITION) - 1;
      const extendedMaxBinId = minBinId + Number(POSITION_MAX_LENGTH) - 1;

      const initPositionTx = await dlmm.createEmptyPosition({
        positionPubKey: extendedPositionKeypair0,
        minBinId,
        maxBinId,
        user: adminKeypair,
      });

      await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

      const lengthToIncrease = extendedMaxBinId - maxBinId;

      const beforePositionAccount = svm.getAccount(
        extendedPositionKeypair0.address,
      );
      assertAccountExists(beforePositionAccount);
      const beforePositionRental = new Decimal(
        beforePositionAccount.lamports.toString(),
      ).div(new Decimal(LAMPORTS_PER_SOL.toString()));

      const { positionExtendCost } = await dlmm.quoteExtendPosition(
        minBinId,
        maxBinId,
        lengthToIncrease,
      );

      const extendPositionTxs = await dlmm.increasePositionLength(
        extendedPositionKeypair0.address,
        ResizeSide.Upper,
        lengthToIncrease,
        adminKeypair,
        adminKeypair,
        true,
      );

      for (const tx of extendPositionTxs) {
        await sendTransaction(svm, tx.instructions, adminKeypair);
      }

      const afterPositionAccount = svm.getAccount(
        extendedPositionKeypair0.address,
      );
      assertAccountExists(afterPositionAccount);
      const afterPositionRental = new Decimal(
        afterPositionAccount.lamports.toString(),
      ).div(new Decimal(LAMPORTS_PER_SOL.toString()));

      const rentalCost = afterPositionRental.sub(beforePositionRental);
      expect(rentalCost.toString()).toBe(positionExtendCost.toString());
    });
  });

  const generateSwapFees = async () => {
    const dlmm = await DLMM.create(rpc, pairKey, opt);

    // Generate some swap fees
    const inAmount = 1n;
    for (const [inToken, outToken] of [
      [dlmm.tokenX, dlmm.tokenY],
      [dlmm.tokenY, dlmm.tokenX],
    ]) {
      const binArraysPubkey = await dlmm
        .getBinArrayForSwap(inToken.publicKey === dlmm.tokenX.publicKey, 3)
        .then((b) => b.map((b) => b.publicKey));

      const swapTx = await dlmm.swap({
        inToken: inToken.publicKey,
        outToken: outToken.publicKey,
        inAmount: inAmount * BigInt(10 ** inToken.mint.data.decimals),
        minOutAmount: 0n,
        user: adminKeypair,
        lbPair: pairKey,
        binArraysPubkey,
      });

      await sendTransaction(svm, swapTx.instructions, adminKeypair);
      await dlmm.refetchStates();
    }
  };

  const assertUserTokenBalanceWithDelta = (
    beforeAccount: ReturnType<typeof getTokenAccount>,
    afterAccount: ReturnType<typeof getTokenAccount>,
    expectedAmount: bigint,
    allowedLamportLoss?: number,
  ) => {
    const delta =
      beforeAccount.amount > afterAccount.amount
        ? beforeAccount.amount - afterAccount.amount
        : afterAccount.amount - beforeAccount.amount;

    if (allowedLamportLoss) {
      const diff = expectedAmount - delta;
      expect(diff < BigInt(allowedLamportLoss)).toBeTruthy();
    } else {
      expect(delta.toString()).toBe(expectedAmount.toString());
    }
  };

  describe("Non extended position", () => {
    afterAll(async () => {
      const dlmm = await DLMM.create(rpc, pairKey, opt);

      const positions = await Promise.all(
        [nonExtendedPositionKeypair0, nonExtendedPositionKeypair1].map(
          (positionKeypairs) => {
            return dlmm.getPosition(positionKeypairs.address).catch((e) => {
              // console.error(e);
              return null;
            });
          },
        ),
      );

      const nonEmptyPositions = positions.filter(Boolean).filter((position) => {
        const amountX = BigInt(position.positionData.totalXAmount);
        const amountY = BigInt(position.positionData.totalYAmount);
        return amountX !== 0n || amountY !== 0n;
      });

      const withdrawAll = nonEmptyPositions.map((position) => {
        return dlmm.removeLiquidity({
          user: adminKeypair,
          position: position.publicKey,
          fromBinId: position.positionData.lowerBinId,
          toBinId: position.positionData.upperBinId,
          bps: BASIS_POINT_MAX,
          shouldClaimAndClose: false,
          skipUnwrapSOL: true,
        });
      });

      const withdrawAllTx = await Promise.all(withdrawAll);

      await Promise.all(
        withdrawAllTx.flat().map((tx) => {
          return sendTransaction(svm, tx.instructions, adminKeypair);
        }),
      );
    });

    describe("Add liquidity", () => {
      it("Add liquidity by strategy", async () => {
        const totalXAmount = 5n * BigInt(10 ** btcDecimal);
        const totalYAmount = 5n * BigInt(10 ** solDecimal);

        const dlmm = await DLMM.create(rpc, pairKey, opt);
        let position = await dlmm.getPosition(
          nonExtendedPositionKeypair0.address,
        );

        const activeBinInfo = await dlmm.getActiveBin();

        const computedInBinAmount = toAmountsBothSideByStrategy(
          dlmm.lbPair.activeId,
          dlmm.lbPair.binStep,
          position.positionData.lowerBinId,
          position.positionData.upperBinId,
          totalXAmount,
          totalYAmount,
          activeBinInfo.xAmount,
          activeBinInfo.yAmount,
          StrategyType.Spot,
          dlmm.tokenX.mint,
          dlmm.tokenY.mint,
          dlmm.clock,
        );

        const addLiquidityTx = await dlmm.addLiquidityByStrategy({
          positionPubKey: nonExtendedPositionKeypair0.address,
          totalXAmount,
          totalYAmount,
          user: adminKeypair,
          strategy: {
            strategyType: StrategyType.Spot,
            minBinId: position.positionData.lowerBinId,
            maxBinId: position.positionData.upperBinId,
          },
          slippage: 0,
        });

        const beforeReserveX = getTokenAccount(svm, dlmm.tokenX.reserve);
        const beforeReserveY = getTokenAccount(svm, dlmm.tokenY.reserve);

        await sendTransaction(svm, addLiquidityTx.instructions, adminKeypair);

        position = await dlmm.getPosition(nonExtendedPositionKeypair0.address);

        const afterReserveX = getTokenAccount(svm, dlmm.tokenX.reserve);
        const afterReserveY = getTokenAccount(svm, dlmm.tokenY.reserve);

        const [computedInAmountX, computedInAmountY] =
          computedInBinAmount.reduce(
            ([totalXAmount, totalYAmount], { amountX, amountY }) => {
              return [totalXAmount + amountX, totalYAmount + amountY];
            },
            [0n, 0n],
          );

        expect(computedInAmountX <= totalXAmount).toBeTruthy();
        expect(computedInAmountY <= totalYAmount).toBeTruthy();

        const reserveXReceivedAmount =
          afterReserveX.amount - beforeReserveX.amount;

        const reserveYReceivedAmount =
          afterReserveY.amount - beforeReserveY.amount;

        // There will be some loss due to:
        // 1. SDK distribute amounts based on strategy (will have loss where total amount in bin <= deposit amount)
        // 2. Chunk the amounts into smaller bin range
        // 3. For each chunk, sum the amounts as deposit amount for the chunk
        // Due to amount feed into step 3 have loss (step 1), the deposit amount passed into the program will be lesser
        let diffX = computedInAmountX - reserveXReceivedAmount;

        let diffY = computedInAmountY - reserveYReceivedAmount;

        expect(Number(diffX)).toBeLessThan(MAX_ALLOWED_LAMPORT_LOSS);
        expect(Number(diffY)).toBeLessThan(MAX_ALLOWED_LAMPORT_LOSS);

        const positionXAmount = BigInt(position.positionData.totalXAmount);
        const positionYAmount = BigInt(position.positionData.totalYAmount);

        diffX = computedInAmountX - positionXAmount;
        diffY = computedInAmountY - positionYAmount;

        expect(Number(diffX)).toBeLessThan(MAX_ALLOWED_LAMPORT_LOSS);
        expect(Number(diffY)).toBeLessThan(MAX_ALLOWED_LAMPORT_LOSS);

        expect(positionXAmount.toString()).toBe(
          reserveXReceivedAmount.toString(),
        );
        expect(positionYAmount.toString()).toBe(
          reserveYReceivedAmount.toString(),
        );
      });

      it("Initialize position and add liquidity by strategy", async () => {
        const totalXAmount = 5n * BigInt(10 ** btcDecimal);
        const totalYAmount = 5n * BigInt(10 ** solDecimal);

        const dlmm = await DLMM.create(rpc, pairKey, opt);

        const minBinId = dlmm.lbPair.activeId - 30;
        const maxBinId = dlmm.lbPair.activeId + 30;

        const activeBinInfo = await dlmm.getActiveBin();

        const computedInBinAmount = toAmountsBothSideByStrategy(
          dlmm.lbPair.activeId,
          dlmm.lbPair.binStep,
          minBinId,
          maxBinId,
          totalXAmount,
          totalYAmount,
          activeBinInfo.xAmount,
          activeBinInfo.yAmount,
          StrategyType.Spot,
          dlmm.tokenX.mint,
          dlmm.tokenY.mint,
          dlmm.clock,
        );

        const initAndAddLiquidityTx =
          await dlmm.initializePositionAndAddLiquidityByStrategy({
            positionPubKey: nonExtendedPositionKeypair1,
            totalXAmount,
            totalYAmount,
            strategy: {
              strategyType: StrategyType.Spot,
              minBinId,
              maxBinId,
            },
            slippage: 0,
            user: adminKeypair,
          });

        const beforeReserveX = getTokenAccount(svm, dlmm.tokenX.reserve);
        const beforeReserveY = getTokenAccount(svm, dlmm.tokenY.reserve);

        await sendTransaction(
          svm,
          initAndAddLiquidityTx.instructions,
          adminKeypair,
        );

        const afterReserveX = getTokenAccount(svm, dlmm.tokenX.reserve);
        const afterReserveY = getTokenAccount(svm, dlmm.tokenY.reserve);

        await dlmm.refetchStates();

        const position = await dlmm.getPosition(
          nonExtendedPositionKeypair1.address,
        );
        expect(position.positionData.lowerBinId).toBe(minBinId);
        expect(position.positionData.upperBinId).toBe(maxBinId);

        const [computedInAmountX, computedInAmountY] =
          computedInBinAmount.reduce(
            ([totalXAmount, totalYAmount], { amountX, amountY }) => {
              return [totalXAmount + amountX, totalYAmount + amountY];
            },
            [0n, 0n],
          );

        expect(computedInAmountX <= totalXAmount).toBeTruthy();
        expect(computedInAmountY <= totalYAmount).toBeTruthy();

        const reserveXReceivedAmount =
          afterReserveX.amount - beforeReserveX.amount;

        const reserveYReceivedAmount =
          afterReserveY.amount - beforeReserveY.amount;

        expect(reserveXReceivedAmount.toString()).toBe(
          computedInAmountX.toString(),
        );

        expect(reserveYReceivedAmount.toString()).toBe(
          computedInAmountY.toString(),
        );

        const positionXAmount = BigInt(position.positionData.totalXAmount);
        const positionYAmount = BigInt(position.positionData.totalYAmount);

        const xDiff = computedInAmountX - positionXAmount;
        const yDiff = computedInAmountY - positionYAmount;

        expect(xDiff <= 1n).toBeTruthy();
        expect(yDiff <= 1n).toBeTruthy();

        expect((positionXAmount + xDiff).toString()).toBe(
          computedInAmountX.toString(),
        );

        expect((positionYAmount + yDiff).toString()).toBe(
          computedInAmountY.toString(),
        );
      });
    });

    describe("Swap", () => {
      it("SwapExactIn quote X into Y and execute swap", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);
        const inAmount = 1n * BigInt(10 ** btcDecimal);
        const swapForY = true;

        const bidBinArrays = await dlmm.getBinArrayForSwap(swapForY, 3);
        const quoteResult = dlmm.swapQuote(
          inAmount,
          swapForY,
          0,
          bidBinArrays,
          false,
        );

        const swapTx = await dlmm.swap({
          inAmount,
          inToken: dlmm.tokenX.publicKey,
          outToken: dlmm.tokenY.publicKey,
          minOutAmount: quoteResult.minOutAmount,
          lbPair: pairKey,
          user: adminKeypair,
          binArraysPubkey: bidBinArrays.map((b) => b.publicKey),
        });

        const [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenX.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });
        const [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenY.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeUserX = getTokenAccount(svm, userXAta);
        const beforeUserY = getTokenAccount(svm, userYAta);

        await sendTransaction(svm, swapTx.instructions, adminKeypair);

        const afterUserX = getTokenAccount(svm, userXAta);
        const afterUserY = getTokenAccount(svm, userYAta);

        const consumedXAmount = beforeUserX.amount - afterUserX.amount;
        const receivedYAmount = afterUserY.amount - beforeUserY.amount;

        expect(consumedXAmount.toString()).toBe(
          quoteResult.consumedInAmount.toString(),
        );
        expect(receivedYAmount.toString()).toBe(
          quoteResult.outAmount.toString(),
        );
      });

      it("SwapExactOut quote Y into X and execute swap", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);
        const outAmount = 1n * BigInt(10 ** btcDecimal);
        const swapForY = false;

        const askBinArrays = await dlmm.getBinArrayForSwap(swapForY, 3);
        const quoteResult = dlmm.swapQuoteExactOut(
          outAmount,
          swapForY,
          0,
          askBinArrays,
        );

        console.log(
          "quote exact out",
          quoteResult.inAmount.toString(),
          quoteResult.outAmount.toString(),
        );

        const swapTx = await dlmm.swapExactOut({
          outAmount,
          inToken: dlmm.tokenY.publicKey,
          outToken: dlmm.tokenX.publicKey,
          maxInAmount: quoteResult.maxInAmount,
          lbPair: pairKey,
          user: adminKeypair,
          binArraysPubkey: askBinArrays.map((b) => b.publicKey),
        });

        const [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenX.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });
        const [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenY.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeUserX = getTokenAccount(svm, userXAta);
        const beforeUserY = getTokenAccount(svm, userYAta);

        await sendTransaction(svm, swapTx.instructions, adminKeypair);

        const afterUserX = getTokenAccount(svm, userXAta);
        const afterUserY = getTokenAccount(svm, userYAta);

        const consumedYAmount = beforeUserY.amount - afterUserY.amount;
        const receivedXAmount = afterUserX.amount - beforeUserX.amount;

        expect(consumedYAmount.toString()).toBe(
          quoteResult.inAmount.toString(),
        );
        expect(receivedXAmount.toString()).toBe(
          quoteResult.outAmount.toString(),
        );
      });

      it("SwapExactOut quote X into Y and execute swap", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);
        const outAmount = 1n * BigInt(10 ** solDecimal);
        const swapForY = true;

        const bidBinArrays = await dlmm.getBinArrayForSwap(swapForY, 3);
        const quoteResult = dlmm.swapQuoteExactOut(
          outAmount,
          swapForY,
          0,
          bidBinArrays,
        );

        console.log(
          "Quote in and out amount",
          quoteResult.inAmount.toString(),
          quoteResult.outAmount.toString(),
        );

        const swapTx = await dlmm.swapExactOut({
          outAmount,
          inToken: dlmm.tokenX.publicKey,
          outToken: dlmm.tokenY.publicKey,
          maxInAmount: quoteResult.maxInAmount,
          lbPair: pairKey,
          user: adminKeypair,
          binArraysPubkey: bidBinArrays.map((b) => b.publicKey),
        });

        const [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenX.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });
        const [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenY.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeUserX = getTokenAccount(svm, userXAta);
        const beforeUserY = getTokenAccount(svm, userYAta);

        await sendTransaction(svm, swapTx.instructions, adminKeypair);

        const afterUserX = getTokenAccount(svm, userXAta);
        const afterUserY = getTokenAccount(svm, userYAta);

        const consumedXAmount = beforeUserX.amount - afterUserX.amount;
        const receivedYAmount = afterUserY.amount - beforeUserY.amount;

        expect(consumedXAmount.toString()).toBe(
          quoteResult.inAmount.toString(),
        );
        expect(receivedYAmount.toString()).toBe(
          quoteResult.outAmount.toString(),
        );
      });

      it("SwapExactIn quote Y into X and execute swap", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);
        const inAmount = 1n * BigInt(10 ** solDecimal);
        const swapForY = false;

        const askBinArrays = await dlmm.getBinArrayForSwap(swapForY, 3);
        const quoteResult = dlmm.swapQuote(
          inAmount,
          swapForY,
          0,
          askBinArrays,
          false,
        );

        const swapTx = await dlmm.swap({
          inAmount,
          inToken: dlmm.tokenY.publicKey,
          outToken: dlmm.tokenX.publicKey,
          minOutAmount: quoteResult.minOutAmount,
          lbPair: pairKey,
          user: adminKeypair,
          binArraysPubkey: askBinArrays.map((b) => b.publicKey),
        });

        const [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenX.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });
        const [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenY.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeUserX = getTokenAccount(svm, userXAta);
        const beforeUserY = getTokenAccount(svm, userYAta);

        await sendTransaction(svm, swapTx.instructions, adminKeypair);

        const afterUserX = getTokenAccount(svm, userXAta);
        const afterUserY = getTokenAccount(svm, userYAta);

        const consumedYAmount = beforeUserY.amount - afterUserY.amount;
        const receivedXAmount = afterUserX.amount - beforeUserX.amount;

        expect(consumedYAmount.toString()).toBe(
          quoteResult.consumedInAmount.toString(),
        );
        expect(receivedXAmount.toString()).toBe(
          quoteResult.outAmount.toString(),
        );
      });
    });

    describe("Claim fees and rewards", () => {
      let userXAta: Address, userYAta: Address;

      beforeEach(async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);
        await generateSwapFees();

        [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenX.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });

        [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenY.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });
      });

      describe("Claim swap fee", () => {
        it("Claim all swap fees", async () => {
          const dlmm = await DLMM.create(rpc, pairKey, opt);

          const beforeUserXAccount = getTokenAccount(svm, userXAta);
          const beforeUserYAccount = getTokenAccount(svm, userYAta);

          const [beforeP0, beforeP1] = await Promise.all([
            dlmm.getPosition(nonExtendedPositionKeypair0.address),
            dlmm.getPosition(nonExtendedPositionKeypair1.address),
          ]);

          const totalClaimableFeeX =
            beforeP0.positionData.feeXExcludeTransferFee +
            beforeP1.positionData.feeXExcludeTransferFee;

          const totalClaimableFeeY =
            beforeP0.positionData.feeYExcludeTransferFee +
            beforeP1.positionData.feeYExcludeTransferFee;

          const claimFeeTxs = await dlmm.claimAllSwapFee({
            owner: adminKeypair,
            positions: [beforeP0, beforeP1],
          });

          expect(claimFeeTxs.length).toBeGreaterThanOrEqual(1);

          await Promise.all(
            claimFeeTxs.map((tx) =>
              sendTransaction(svm, tx.instructions, adminKeypair),
            ),
          );

          const afterUserXAccount = getTokenAccount(svm, userXAta);
          const afterUserYAccount = getTokenAccount(svm, userYAta);

          assertUserTokenBalanceWithDelta(
            beforeUserXAccount,
            afterUserXAccount,
            totalClaimableFeeX,
          );

          assertUserTokenBalanceWithDelta(
            beforeUserYAccount,
            afterUserYAccount,
            totalClaimableFeeY,
          );

          const [afterP0, afterP1] = await Promise.all([
            dlmm.getPosition(nonExtendedPositionKeypair0.address),
            dlmm.getPosition(nonExtendedPositionKeypair1.address),
          ]);

          expect(afterP0.positionData.feeX === 0n).toBeTruthy();
          expect(afterP0.positionData.feeY === 0n).toBeTruthy();

          expect(afterP1.positionData.feeX === 0n).toBeTruthy();
          expect(afterP1.positionData.feeY === 0n).toBeTruthy();
        });

        it("Claim swap fee", async () => {
          const dlmm = await DLMM.create(rpc, pairKey, opt);

          for (const positionKey of [
            nonExtendedPositionKeypair0.address,
            nonExtendedPositionKeypair1.address,
          ]) {
            const beforePosition = await dlmm.getPosition(positionKey);

            const beforeUserXAccount = getTokenAccount(svm, userXAta);
            const beforeUserYAccount = getTokenAccount(svm, userYAta);

            const claimFeeTxs = await dlmm.claimSwapFee({
              owner: adminKeypair,
              position: beforePosition,
            });

            await Promise.all(
              claimFeeTxs.map((tx) =>
                sendTransaction(svm, tx.instructions, adminKeypair),
              ),
            );

            const afterUserXAccount = getTokenAccount(svm, userXAta);
            const afterUserYAccount = getTokenAccount(svm, userYAta);

            assertUserTokenBalanceWithDelta(
              beforeUserXAccount,
              afterUserXAccount,
              beforePosition.positionData.feeXExcludeTransferFee,
            );

            assertUserTokenBalanceWithDelta(
              beforeUserYAccount,
              afterUserYAccount,
              beforePosition.positionData.feeYExcludeTransferFee,
            );

            const afterPosition = await dlmm.getPosition(positionKey);
            expect(afterPosition.positionData.feeX === 0n).toBeTruthy();
            expect(afterPosition.positionData.feeY === 0n).toBeTruthy();
          }
        });
      });

      describe("Claim fees and rewards together", () => {
        beforeEach(async () => {
          // Generate some fees
          advanceTimeBy(svm, 1);
        });

        it("Claim fee and reward by position", async () => {
          for (const positionKey of [
            nonExtendedPositionKeypair0.address,
            nonExtendedPositionKeypair1.address,
          ]) {
            const dlmm = await DLMM.create(rpc, pairKey, opt);
            const beforePositionState = await dlmm.getPosition(positionKey);

            const beforeUserX = getTokenAccount(svm, userXAta);
            const beforeUserY = getTokenAccount(svm, userYAta);

            const claimTxs = await dlmm.claimAllRewardsByPosition({
              position: beforePositionState,
              owner: adminKeypair,
            });

            expect(claimTxs.length).toBeGreaterThanOrEqual(1);

            await Promise.all(
              claimTxs.map((tx) => {
                return sendTransaction(svm, tx.instructions, adminKeypair);
              }),
            );

            const afterPositionState = await dlmm.getPosition(positionKey);
            expect(afterPositionState.positionData.feeX === 0n).toBeTruthy();
            expect(afterPositionState.positionData.feeY === 0n).toBeTruthy();

            const afterUserX = getTokenAccount(svm, userXAta);

            const claimedFeeX = afterUserX.amount - beforeUserX.amount;

            expect(claimedFeeX.toString()).toBe(
              beforePositionState.positionData.feeXExcludeTransferFee.toString(),
            );

            const afterUserY = getTokenAccount(svm, userYAta);

            const claimedFeeY = afterUserY.amount - beforeUserY.amount;

            expect(claimedFeeY.toString()).toBe(
              beforePositionState.positionData.feeYExcludeTransferFee.toString(),
            );
          }
        });

        it("Claim all positions fees and rewards", async () => {
          const dlmm = await DLMM.create(rpc, pairKey, opt);

          const [beforeP0, beforeP1] = await Promise.all([
            dlmm.getPosition(nonExtendedPositionKeypair0.address),
            dlmm.getPosition(nonExtendedPositionKeypair1.address),
          ]);

          const beforeUserX = getTokenAccount(svm, userXAta);
          const beforeUserY = getTokenAccount(svm, userYAta);

          const totalClaimableFeeX =
            beforeP0.positionData.feeXExcludeTransferFee +
            beforeP1.positionData.feeXExcludeTransferFee;

          const totalClaimableFeeY =
            beforeP0.positionData.feeYExcludeTransferFee +
            beforeP1.positionData.feeYExcludeTransferFee;

          const claimTxs = await dlmm.claimAllRewards({
            owner: adminKeypair,
            positions: [beforeP0, beforeP1],
          });

          expect(claimTxs.length).toBeGreaterThanOrEqual(1);

          await Promise.all(
            claimTxs.map((tx) => {
              return sendTransaction(svm, tx.instructions, adminKeypair);
            }),
          );

          const afterUserX = getTokenAccount(svm, userXAta);
          const afterUserY = getTokenAccount(svm, userYAta);

          const [afterP0, afterP1] = await Promise.all([
            dlmm.getPosition(nonExtendedPositionKeypair0.address),
            dlmm.getPosition(nonExtendedPositionKeypair1.address),
          ]);

          expect(afterP0.positionData.feeX === 0n).toBeTruthy();
          expect(afterP0.positionData.feeY === 0n).toBeTruthy();

          expect(afterP1.positionData.feeX === 0n).toBeTruthy();
          expect(afterP1.positionData.feeY === 0n).toBeTruthy();

          const claimedFeeX = afterUserX.amount - beforeUserX.amount;

          expect(claimedFeeX.toString()).toBe(totalClaimableFeeX.toString());

          const claimedFeeY = afterUserY.amount - beforeUserY.amount;

          expect(claimedFeeY.toString()).toBe(totalClaimableFeeY.toString());
        });
      });
    });

    describe("Remove liquidity", () => {
      beforeAll(async () => {
        await generateSwapFees();
      });

      it("Remove liquidity without claim and close successfully", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);

        const beforePosition = await dlmm.getPosition(
          nonExtendedPositionKeypair0.address,
        );

        const fromBinId = dlmm.lbPair.activeId - 1;
        const toBinId = dlmm.lbPair.activeId + 1;

        let expectedAmountX = 0n;
        let expectedAmountY = 0n;

        const [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenX.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });

        const [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenY.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeUserX = getTokenAccount(svm, userXAta);
        const beforeUserY = getTokenAccount(svm, userYAta);

        for (const binData of beforePosition.positionData.positionBinData) {
          if (binData.binId >= fromBinId && binData.binId <= toBinId) {
            expect(BigInt(binData.positionLiquidity) === 0n).toBeFalsy();
            expectedAmountX += BigInt(binData.positionXAmount);

            expectedAmountY += BigInt(binData.positionYAmount);
          }
        }

        const expectedAmountXExcludeTranferFee =
          calculateTransferFeeExcludedAmount(
            expectedAmountX,
            dlmm.tokenX.mint,
            dlmm.clock.epoch,
          ).amount;

        const expectedAmountYExcludeTranferFee =
          calculateTransferFeeExcludedAmount(
            expectedAmountY,
            dlmm.tokenY.mint,
            dlmm.clock.epoch,
          ).amount;

        const removeLiquidityTxs = await dlmm.removeLiquidity({
          position: nonExtendedPositionKeypair0.address,
          fromBinId,
          toBinId,
          bps: BASIS_POINT_MAX,
          user: adminKeypair,
          shouldClaimAndClose: false,
          skipUnwrapSOL: true,
        });

        await Promise.all(
          removeLiquidityTxs.map((tx) =>
            sendTransaction(svm, tx.instructions, adminKeypair),
          ),
        );

        const afterUserX = getTokenAccount(svm, userXAta);
        const afterUserY = getTokenAccount(svm, userYAta);

        const amountX = afterUserX.amount - beforeUserX.amount;
        const amountY = afterUserY.amount - beforeUserY.amount;

        expect(amountX.toString()).toBe(
          expectedAmountXExcludeTranferFee.toString(),
        );
        expect(amountY.toString()).toBe(
          expectedAmountYExcludeTranferFee.toString(),
        );
      });

      it("Remove liquidity with claim and close successfully", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);

        const beforePosition = await dlmm.getPosition(
          nonExtendedPositionKeypair0.address,
        );

        const fromBinId = beforePosition.positionData.lowerBinId;
        const toBinId = beforePosition.positionData.upperBinId;

        let expectedAmountX = 0n;
        let expectedAmountY = 0n;

        const [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenX.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });

        const [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.tokenY.publicKey,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeUserX = getTokenAccount(svm, userXAta);
        const beforeUserY = getTokenAccount(svm, userYAta);

        for (const binData of beforePosition.positionData.positionBinData) {
          if (binData.binId >= fromBinId && binData.binId <= toBinId) {
            expectedAmountX +=
              BigInt(binData.positionXAmount) +
              BigInt(binData.positionFeeXAmount);

            expectedAmountY +=
              BigInt(binData.positionYAmount) +
              BigInt(binData.positionFeeYAmount);
          }
        }

        const expectedAmountXExcludeTranferFee =
          calculateTransferFeeExcludedAmount(
            expectedAmountX,
            dlmm.tokenX.mint,
            dlmm.clock.epoch,
          ).amount;

        const expectedAmountYExcludeTranferFee =
          calculateTransferFeeExcludedAmount(
            expectedAmountY,
            dlmm.tokenY.mint,
            dlmm.clock.epoch,
          ).amount;

        const removeLiquidityTxs = await dlmm.removeLiquidity({
          position: nonExtendedPositionKeypair0.address,
          fromBinId,
          toBinId,
          bps: BASIS_POINT_MAX,
          user: adminKeypair,
          shouldClaimAndClose: true,
          skipUnwrapSOL: true,
        });

        expect(Array.isArray(removeLiquidityTxs)).toBeTruthy();
        expect(removeLiquidityTxs.length).toBeGreaterThanOrEqual(1);

        for (const tx of removeLiquidityTxs) {
          await sendTransaction(svm, tx.instructions, adminKeypair);
        }

        const afterUserX = getTokenAccount(svm, userXAta);
        const afterUserY = getTokenAccount(svm, userYAta);

        const amountX = afterUserX.amount - beforeUserX.amount;
        const amountY = afterUserY.amount - beforeUserY.amount;

        // LTE due to multiple transfer fee round down precision loss
        expect(amountX <= expectedAmountXExcludeTranferFee).toBeTruthy();
        expect(amountY <= expectedAmountYExcludeTranferFee).toBeTruthy();

        const positionAccount = svm.getAccount(
          nonExtendedPositionKeypair0.address,
        );

        expect(positionAccount.exists).toBe(false);
      });
    });
  });

  describe("Extend / Shrink position", () => {
    describe("Extended position", () => {
      it("Increase from 1 to 1400 max length", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);
        const sides = [ResizeSide.Lower, ResizeSide.Upper];

        for (const side of sides) {
          const positionKp = await generateKeyPairSigner();

          const initPositionTx = await dlmm.createEmptyPosition({
            positionPubKey: positionKp,
            minBinId: dlmm.lbPair.activeId,
            maxBinId: dlmm.lbPair.activeId,
            user: adminKeypair,
          });

          await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

          const beforePositionState = await dlmm.getPosition(
            positionKp.address,
          );

          const width =
            beforePositionState.positionData.upperBinId -
            beforePositionState.positionData.lowerBinId +
            1;

          const expandPositionTxs = await dlmm.increasePositionLength(
            positionKp.address,
            side,
            Number(POSITION_MAX_LENGTH) - width,
            adminKeypair,
            adminKeypair,
          );

          for (const tx of expandPositionTxs) {
            await sendTransaction(svm, tx.instructions, adminKeypair);
          }

          const afterPositionState = await dlmm.getPosition(positionKp.address);

          const newWidth =
            afterPositionState.positionData.upperBinId -
            afterPositionState.positionData.lowerBinId +
            1;

          expect(newWidth).toBe(Number(POSITION_MAX_LENGTH));

          switch (side) {
            case ResizeSide.Lower: {
              expect(afterPositionState.positionData.lowerBinId).toBeLessThan(
                beforePositionState.positionData.lowerBinId,
              );
              break;
            }
            case ResizeSide.Upper: {
              expect(
                afterPositionState.positionData.upperBinId,
              ).toBeGreaterThan(beforePositionState.positionData.upperBinId);
              break;
            }
          }
        }
      });

      it("Decrease from 1400 max length to 1", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);
        const sides = [ResizeSide.Lower, ResizeSide.Upper];

        for (const side of sides) {
          const positionKp = await generateKeyPairSigner();

          const initPositionTx = await dlmm.createEmptyPosition({
            positionPubKey: positionKp,
            minBinId: dlmm.lbPair.activeId,
            maxBinId: dlmm.lbPair.activeId,
            user: adminKeypair,
          });

          await sendTransaction(svm, initPositionTx.instructions, adminKeypair);

          const beforePositionState = await dlmm.getPosition(
            positionKp.address,
          );

          const width =
            beforePositionState.positionData.upperBinId -
            beforePositionState.positionData.lowerBinId +
            1;

          const expandPositionTxs = await dlmm.increasePositionLength(
            positionKp.address,
            side,
            Number(POSITION_MAX_LENGTH) - width,
            adminKeypair,
            adminKeypair,
          );

          for (const tx of expandPositionTxs) {
            await sendTransaction(svm, tx.instructions, adminKeypair);
          }

          let afterPositionState = await dlmm.getPosition(positionKp.address);

          let newWidth =
            afterPositionState.positionData.upperBinId -
            afterPositionState.positionData.lowerBinId +
            1;

          expect(newWidth).toBe(Number(POSITION_MAX_LENGTH));

          const shrinkPositionTxs = await dlmm.decreasePositionLength(
            positionKp.address,
            side,
            Number(POSITION_MAX_LENGTH),
            adminKeypair,
            true,
          );

          for (const tx of shrinkPositionTxs) {
            await sendTransaction(svm, tx.instructions, adminKeypair);
          }

          afterPositionState = await dlmm.getPosition(positionKp.address);
          newWidth =
            afterPositionState.positionData.upperBinId -
            afterPositionState.positionData.lowerBinId +
            1;

          expect(newWidth).toBe(1);
        }
      });
    });

    describe("Initialize multiple extended position and add liquidity to strategy", () => {
      it("Initialize multiple extended position and add liquidity to strategy", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);

        // console.log("🚀 ~ dlmm:", dlmm.pubkey);

        const totalXAmount = 1_000_000_000n;
        const totalYAmount = 1_000_000_000n;
        const minBinId = dlmm.lbPair.activeId - 2000;
        const maxBinId = dlmm.lbPair.activeId + 2000;

        const [userTokenX] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenXMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });
        const [userTokenY] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenYMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeTokenX = getBalance(svm, userTokenX);
        const beforeTokenY = getBalance(svm, userTokenY);

        const { instructionsByPositions } =
          await dlmm.initializeMultiplePositionAndAddLiquidityByStrategy(
            async (count) => {
              const positionKeypairs = [];
              for (let i = 0; i < count; i++) {
                const positionKeypair = await generateKeyPairSigner();
                positionKeypairs.push(positionKeypair);
              }
              return positionKeypairs;
            },
            totalXAmount,
            totalYAmount,
            {
              minBinId,
              maxBinId,
              strategyType: StrategyType.Curve,
            },
            adminKeypair,
            adminKeypair,
            0,
          );

        // Have to execute sequentially due to position auto resize
        for (const {
          initializePositionIx,
          addLiquidityIxs,
        } of instructionsByPositions) {
          await sendTransaction(svm, [initializePositionIx], adminKeypair);

          for (const addLiquidityIx of addLiquidityIxs) {
            await sendTransaction(svm, addLiquidityIx, adminKeypair);
          }
        }
        await logLbPairLiquidities(
          pairKey,
          dlmm.lbPair.binStep,
          rpc,
          programAddress,
        );

        const afterTokenX = getBalance(svm, userTokenX);
        const afterTokenY = getBalance(svm, userTokenY);

        const consumedTokenX = beforeTokenX - afterTokenX;
        const consumedTokenY = beforeTokenY - afterTokenY;

        // Due to transfer fee
        expect(consumedTokenX >= totalXAmount).toBeTruthy();
        expect(consumedTokenY <= totalYAmount).toBeTruthy();
      });

      async function sendVersion0TransactionWithLookupTable(
        instructions: readonly Instruction[],
        payer: TransactionSigner,
        lookupTableAddress: Address,
        lookupTableAddresses: Address[],
      ) {
        const message = pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayerSigner(payer, m),
          (m) =>
            setTransactionMessageLifetimeUsingBlockhash(
              { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 0n },
              m,
            ),
          (m) => setTransactionMessageComputeUnitLimit(1_400_000, m),
          (m) =>
            setTransactionMessageLoadedAccountsDataSizeLimit(
              64 * 1024 * 1024,
              m,
            ),
          (m) => appendTransactionMessageInstructions(instructions, m),
          (m) =>
            compressTransactionMessageUsingAddressLookupTables(m, {
              [lookupTableAddress]: lookupTableAddresses,
            }),
        );
        const transaction = await signTransactionMessageWithSigners(message);

        const compiled = getCompiledTransactionMessageDecoder().decode(
          transaction.messageBytes,
        );
        expect(compiled.version).toBe(0);
        expect(
          "addressTableLookups" in compiled &&
            compiled.addressTableLookups?.map((l) => l.lookupTableAddress),
        ).toEqual([lookupTableAddress]);
        expect(getTransactionSize(transaction)).toBeLessThanOrEqual(
          LEGACY_TRANSACTION_SIZE_LIMIT,
        );

        const result = svm.sendTransaction(transaction);
        svm.expireBlockhash();
        if (result instanceof FailedTransactionMetadata) {
          throw new Error(result.meta().prettyLogs());
        }
      }

      it("Initialize multiple extended position and add liquidity to strategy 2", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);

        // console.log("🚀 ~ dlmm:", dlmm.pubkey);

        const ALT_PROGRAM_ADDRESS = address(
          "AddressLookupTab1e1111111111111111111111111",
        );
        const recentSlot = svm.getClock().slot;
        const [altAddress, altBump] = await getProgramDerivedAddress({
          programAddress: ALT_PROGRAM_ADDRESS,
          seeds: [
            getAddressEncoder().encode(adminKeypair.address),
            getU64Encoder().encode(recentSlot),
          ],
        });

        const lookupTableAddresses = [
          TOKEN_PROGRAM_ADDRESS,
          TOKEN_2022_PROGRAM_ADDRESS,
          SYSTEM_PROGRAM_ADDRESS,
          (await deriveEventAuthority(dlmm.programAddress))[0],
          MEMO_PROGRAM_ID,
          NATIVE_MINT,
        ];

        const altAccounts = [
          { address: altAddress, role: AccountRole.WRITABLE },
          {
            address: adminKeypair.address,
            role: AccountRole.READONLY_SIGNER,
            signer: adminKeypair,
          },
          {
            address: adminKeypair.address,
            role: AccountRole.WRITABLE_SIGNER,
            signer: adminKeypair,
          },
          { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
        ] as const;

        const initALTIx = {
          programAddress: ALT_PROGRAM_ADDRESS,
          accounts: altAccounts,
          data: getStructEncoder([
            ["discriminator", getU32Encoder()],
            ["recentSlot", getU64Encoder()],
            ["bump", getU8Encoder()],
          ]).encode({ discriminator: 0, recentSlot, bump: altBump }),
        };

        const extendInstruction = {
          programAddress: ALT_PROGRAM_ADDRESS,
          accounts: altAccounts,
          data: getStructEncoder([
            ["discriminator", getU32Encoder()],
            [
              "addresses",
              getArrayEncoder(getAddressEncoder(), {
                size: getU64Encoder(),
              }),
            ],
          ]).encode({
            discriminator: 2,
            addresses: lookupTableAddresses,
          }),
        };

        await sendTransaction(
          svm,
          [initALTIx, extendInstruction],
          adminKeypair,
        );
        advanceSlotsBy(svm, 1);

        const totalXAmount = 1_000_000_000n;
        const totalYAmount = 1_000_000_000n;
        const minBinId = dlmm.lbPair.activeId - 2000;
        const maxBinId = dlmm.lbPair.activeId + 2000;

        const [userTokenX] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenXMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });
        const [userTokenY] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenYMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeTokenX = getBalance(svm, userTokenX);
        const beforeTokenY = getBalance(svm, userTokenY);

        const { instructionsByPositions } =
          await dlmm.initializeMultiplePositionAndAddLiquidityByStrategy2(
            async (count) => {
              const positionKeypairs = [];
              for (let i = 0; i < count; i++) {
                const positionKeypair = await generateKeyPairSigner();
                positionKeypairs.push(positionKeypair);
              }
              return positionKeypairs;
            },
            totalXAmount,
            totalYAmount,
            {
              minBinId,
              maxBinId,
              strategyType: StrategyType.Curve,
            },
            adminKeypair,
            adminKeypair,
            0,
            altAddress,
          );

        for (const { transactionInstructions } of instructionsByPositions) {
          for (const ixs of transactionInstructions) {
            await sendVersion0TransactionWithLookupTable(
              ixs,
              adminKeypair,
              altAddress,
              lookupTableAddresses,
            );
          }
        }

        await logLbPairLiquidities(
          pairKey,
          dlmm.lbPair.binStep,
          rpc,
          programAddress,
        );

        const positions = await Promise.all(
          instructionsByPositions.map(({ positionKeypair }) =>
            dlmm.getPosition(positionKeypair.address),
          ),
        );

        for (const position of positions) {
          const width =
            position.positionData.upperBinId -
            position.positionData.lowerBinId +
            1;
          // console.log("🚀 ~ Position width:", width);
        }

        let positionMinBinId = Number.MAX_SAFE_INTEGER;
        let positionMaxBinId = Number.MIN_SAFE_INTEGER;

        for (const position of positions) {
          if (position.positionData.lowerBinId < positionMinBinId) {
            positionMinBinId = position.positionData.lowerBinId;
          }
          if (position.positionData.upperBinId > positionMaxBinId) {
            positionMaxBinId = position.positionData.upperBinId;
          }
        }

        expect(positionMinBinId).toBe(minBinId);
        expect(positionMaxBinId).toBe(maxBinId);

        const afterTokenX = getBalance(svm, userTokenX);
        const afterTokenY = getBalance(svm, userTokenY);

        const consumedTokenX = beforeTokenX - afterTokenX;
        const consumedTokenY = beforeTokenY - afterTokenY;

        // Due to transfer fee
        expect(consumedTokenX >= totalXAmount).toBeTruthy();
        expect(consumedTokenY <= totalYAmount).toBeTruthy();
      });
    });

    describe("Add liquidity chunk", () => {
      it("Add liquidity chunk", async () => {
        const dlmm = await DLMM.create(rpc, pairKey, opt);

        // console.log("🚀 ~ dlmm:", dlmm.pubkey);

        const totalXAmount = 1_000_000_000n;
        const totalYAmount = 1_000_000_000n;

        const minBinId = dlmm.lbPair.activeId - 400;
        const maxBinId = dlmm.lbPair.activeId + 400;

        const positionKp = await generateKeyPairSigner();

        const initPositionIx = await dlmm.createEmptyPosition({
          positionPubKey: positionKp,
          minBinId,
          maxBinId: minBinId + Number(DEFAULT_BIN_PER_POSITION) - 1,
          user: adminKeypair,
        });

        await sendTransaction(svm, initPositionIx.instructions, adminKeypair);

        const [userTokenX] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenXMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });
        const [userTokenY] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenYMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeTokenX = getBalance(svm, userTokenX);
        const beforeTokenY = getBalance(svm, userTokenY);

        const addLiquidityTxs = await dlmm.addLiquidityByStrategyChunkable({
          positionPubKey: positionKp.address,
          totalXAmount,
          totalYAmount,
          strategy: {
            minBinId,
            maxBinId,
            strategyType: StrategyType.Curve,
          },
          user: adminKeypair,
          slippage: 1,
        });

        for (const addLiquidityTx of addLiquidityTxs) {
          await sendTransaction(svm, addLiquidityTx.instructions, adminKeypair);
        }

        await logLbPairLiquidities(
          pairKey,
          dlmm.lbPair.binStep,
          rpc,
          programAddress,
        );

        const afterTokenX = getBalance(svm, userTokenX);
        const afterTokenY = getBalance(svm, userTokenY);

        const consumedTokenX = beforeTokenX - afterTokenX;
        const consumedTokenY = beforeTokenY - afterTokenY;

        // Due to transfer fee
        expect(consumedTokenX >= totalXAmount).toBeTruthy();
        expect(consumedTokenY <= totalYAmount).toBeTruthy();
      });

      it("Add liquidity by weight2 chunk", async () => {
        const totalXAmount = 5n * BigInt(10 ** btcDecimal);
        const totalYAmount = 5n * BigInt(10 ** solDecimal);

        const dlmm = await DLMM.create(rpc, pairKey, opt);

        const positionKp = await generateKeyPairSigner();

        const minBinId = dlmm.lbPair.activeId - 200;
        const maxBinId = dlmm.lbPair.activeId + 200;

        let tx = await dlmm.createExtendedEmptyPosition(
          minBinId,
          maxBinId,
          positionKp,
          adminKeypair,
        );

        await sendTransaction(svm, tx.instructions, adminKeypair);

        const xAmountBps = Math.floor(
          10_000 / (maxBinId - dlmm.lbPair.activeId + 1),
        );
        const yAmountBps = Math.floor(
          10_000 / (dlmm.lbPair.activeId - minBinId + 1),
        );

        const xYAmountDistribution: BinAndAmount[] = [];

        let totalXBps = 0;
        let totalYBps = 0;

        for (let binId = minBinId; binId <= maxBinId; binId++) {
          if (binId < dlmm.lbPair.activeId) {
            xYAmountDistribution.push({
              binId,
              xAmountBpsOfTotal: 0,
              yAmountBpsOfTotal: yAmountBps,
            });

            totalYBps = totalYBps + yAmountBps;
          } else if (binId > dlmm.lbPair.activeId) {
            xYAmountDistribution.push({
              binId,
              xAmountBpsOfTotal: xAmountBps,
              yAmountBpsOfTotal: 0,
            });

            totalXBps = totalXBps + xAmountBps;
          } else {
            xYAmountDistribution.push({
              binId,
              xAmountBpsOfTotal: xAmountBps,
              yAmountBpsOfTotal: yAmountBps,
            });

            totalXBps = totalXBps + xAmountBps;
            totalYBps = totalYBps + yAmountBps;
          }
        }

        const xBpsLoss = 10_000 - totalXBps;
        const yBpsLoss = 10_000 - totalYBps;

        xYAmountDistribution[0].yAmountBpsOfTotal =
          xYAmountDistribution[0].yAmountBpsOfTotal + yBpsLoss;
        xYAmountDistribution[
          xYAmountDistribution.length - 1
        ].xAmountBpsOfTotal =
          xYAmountDistribution[xYAmountDistribution.length - 1]
            .xAmountBpsOfTotal + xBpsLoss;

        let txs = await dlmm.addLiquidityByWeight2(
          {
            positionPubKey: positionKp.address,
            totalXAmount,
            totalYAmount,
            xYAmountDistribution,
            user: adminKeypair,
            slippage: 0,
          },
          // 50 bin per chunk
          50,
        );

        const [userXAta] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenXMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenX.owner,
        });

        const [userYAta] = await findAssociatedTokenPda({
          mint: dlmm.lbPair.tokenYMint,
          owner: adminKeypair.address,
          tokenProgram: dlmm.tokenY.owner,
        });

        const beforeUserXTokenAccount = getTokenAccount(svm, userXAta);
        const beforeUserYTokenAccount = getTokenAccount(svm, userYAta);

        for (const tx of txs) {
          await sendTransaction(svm, tx.instructions, adminKeypair);
        }

        const afterUserXTokenAccount = getTokenAccount(svm, userXAta);
        const afterUserYTokenAccount = getTokenAccount(svm, userYAta);

        const depositedXAmount =
          beforeUserXTokenAccount.amount - afterUserXTokenAccount.amount;
        const depositedYAmount =
          beforeUserYTokenAccount.amount - afterUserYTokenAccount.amount;

        const xRatio = new Decimal(depositedXAmount.toString()).div(
          new Decimal(totalXAmount.toString()),
        );

        const yRatio = new Decimal(depositedYAmount.toString()).div(
          new Decimal(totalYAmount.toString()),
        );

        // Due to SDK bps to weight conversion + on chain precision loss
        // When running single test iw will be 0.999 ... not sure which part causes the flakiness
        expect(xRatio.toNumber()).toBeGreaterThan(0.88);
        expect(yRatio.toNumber()).toBeGreaterThan(0.88);
      });
    });
  });

  describe("Oracle", () => {
    it("increaseOracleLength", async () => {
      const dlmm = await DLMM.create(rpc, pairKey, opt);
      const oracleBefore = await dlmm.getOracle();
      const lengthBefore = oracleBefore.metadata.length;

      const lengthToAdd = 5n;
      const tx = await dlmm.increaseOracleLength(lengthToAdd, adminKeypair);
      await sendTransaction(svm, tx.instructions, adminKeypair);

      const oracleAfter = await dlmm.getOracle();
      expect(Number(oracleAfter.metadata.length)).toBe(
        Number(lengthBefore) + Number(lengthToAdd),
      );
    });
  });

  describe("Position fetcher", () => {
    const pairWithPositionKey: {
      pair: Address;
      position: Address;
      user: Address;
    }[] = [];

    beforeAll(async () => {
      const pairs = await DLMM.getLbPairs(rpc, opt);

      for (const pair of pairs) {
        const userKeypair = await generateKeyPairSigner();

        svm.airdrop(userKeypair.address, lamports(1n * LAMPORTS_PER_SOL));

        const positionKeypair = await generateKeyPairSigner();
        const dlmm = await DLMM.create(rpc, pair.publicKey, opt);

        const minBinId = -30;
        const maxBinId = 30;

        const createPositionAndBinArraysTx = await dlmm.createEmptyPosition({
          positionPubKey: positionKeypair,
          minBinId,
          maxBinId,
          user: userKeypair,
        });

        await sendTransaction(
          svm,
          createPositionAndBinArraysTx.instructions,
          userKeypair,
        );

        pairWithPositionKey.push({
          pair: pair.publicKey,
          position: positionKeypair.address,
          user: userKeypair.address,
        });
      }
    });

    it("Load position by user and pair successfully", async () => {
      for (const { pair, position, user } of pairWithPositionKey) {
        const dlmm = await DLMM.create(rpc, pair, opt);
        const { userPositions } = await dlmm.getPositionsByUserAndLbPair(user);

        expect(userPositions.length).toBe(1);
        expect(
          userPositions.find((x) => x.publicKey === position),
        ).toBeDefined();
        expect(
          userPositions.filter((x) => x.positionData.owner === user).length,
        ).toBe(userPositions.length);
      }
    });

    it("Load all positions by user successfully", async () => {
      const pairKeyedPosition = await DLMM.getAllLbPairPositionsByUser(
        rpc,
        adminKeypair.address,
        opt,
      );

      const positionContainers = Array.from(pairKeyedPosition.values());
      const positions = positionContainers.flatMap(
        (x) => x.lbPairPositionsData,
      );

      for (const position of positions) {
        expect(
          position.positionData.owner === adminKeypair.address,
        ).toBeTruthy();
      }
    });
  });
});
