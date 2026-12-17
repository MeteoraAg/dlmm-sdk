import {
  address,
  assertAccountExists,
  createSolanaRpc,
  fetchEncodedAccount,
  generateKeyPairSigner,
  getAddressEncoder,
  getI32Encoder,
  getProgramDerivedAddress,
  getU32Encoder,
  isAddress,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import Decimal from "decimal.js";
import type { LiteSVM } from "litesvm";
import {
  ConcreteFunctionType,
  DEFAULT_BIN_PER_POSITION,
  LBCLMM_PROGRAM_IDS,
  NATIVE_MINT,
} from "../dlmm/constants";
import {
  binIdToBinArrayIndex,
  deriveBinArray,
  deriveEventAuthority,
  deriveLbPair2,
  deriveOracle,
  derivePermissionLbPair,
  derivePresetParameter2,
  deriveReserve,
} from "../dlmm/helpers";
import { computeBaseFactorFromFeeBps } from "../dlmm/helpers/math";
import { wrapPosition } from "../dlmm/helpers/positions";
import IDL from "../dlmm/idl/idl.json";
import { DLMM } from "../dlmm/index";
import {
  ActivationType,
  ChunkCallbackInfo,
  GetPositionsOpt,
  PairType,
  StrategyType,
} from "../dlmm/types";
import {
  fetchBinArray,
  fetchPositionV2,
  getInitializePermissionLbPairInstruction,
  getInitializePositionByOperatorInstruction,
} from "../generated";
import { createWhitelistOperator, OperatorPermission } from "./helper";
import {
  advanceSlotsBy,
  createMint,
  createSvmRpc,
  getBalance,
  getOrCreateAssociatedTokenAccount,
  initializeSVM,
  LAMPORTS_PER_SOL,
  LOCAL_ADMIN_KEYPAIR,
  mintTo,
  sendTransaction,
  transfer,
} from "./helpers";

const adminKeypair = LOCAL_ADMIN_KEYPAIR;

const operatorKeypair = await generateKeyPairSigner();

const btcDecimal = 8;
const usdcDecimal = 6;

const CONSTANTS = Object.entries(IDL.constants);
const BIN_ARRAY_BITMAP_SIZE = BigInt(
  CONSTANTS.find(([k, v]) => v.name == "BIN_ARRAY_BITMAP_SIZE")[1].value,
);
export const MAX_BIN_PER_ARRAY = BigInt(
  CONSTANTS.find(([k, v]) => v.name == "MAX_BIN_PER_ARRAY")[1].value,
);

const ACTIVE_ID_OUT_OF_RANGE = Number(BIN_ARRAY_BITMAP_SIZE + 1n);
const DEFAULT_ACTIVE_ID = 5660;
const DEFAULT_BIN_STEP = 10;
const DEFAULT_BASE_FACTOR = 10000;
const DEFAULT_BASE_FACTOR_2 = 4000;

const programId = LBCLMM_PROGRAM_IDS["localhost"];

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;
let BTC: Address;
let USDC: Address;
let lbClmm: DLMM;
let lbClmmWithBitMapExt: DLMM;
let lbPairPubkey: Address;
let lbPairWithBitMapExtPubkey: Address;
let userBTC: Address;
let userUSDC: Address;
let presetParamPda: Address;
let presetParamPda2: Address;

const positionKeypair = await generateKeyPairSigner();

async function getAssociatedTokenAddress(mint: Address, owner: Address) {
  const [ata] = await findAssociatedTokenPda({
    mint,
    owner,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  return ata;
}

function assertAmountWithPrecision(
  actualAmount: number,
  expectedAmount: number,
  precisionPercent: number,
) {
  if (expectedAmount == 0 && actualAmount == 0) {
    return;
  }
  let maxAmount, minAmount;
  if (expectedAmount > actualAmount) {
    maxAmount = expectedAmount;
    minAmount = actualAmount;
  } else {
    maxAmount = actualAmount;
    minAmount = expectedAmount;
  }
  let diff = ((maxAmount - minAmount) * 100) / maxAmount;
  expect(diff).toBeLessThan(precisionPercent);
}

describe("SDK test", () => {
  beforeAll(async () => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);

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

    [lbPairPubkey] = await deriveLbPair2(
      BTC,
      USDC,
      DEFAULT_BIN_STEP,
      DEFAULT_BASE_FACTOR,
      programId,
    );

    [lbPairWithBitMapExtPubkey] = await deriveLbPair2(
      NATIVE_MINT,
      USDC,
      DEFAULT_BIN_STEP,
      DEFAULT_BASE_FACTOR_2,
      programId,
    );

    [presetParamPda] = await derivePresetParameter2(
      DEFAULT_BIN_STEP,
      DEFAULT_BASE_FACTOR,
      programId,
    );

    [presetParamPda2] = await derivePresetParameter2(
      DEFAULT_BIN_STEP,
      DEFAULT_BASE_FACTOR_2,
      programId,
    );
  });

  describe("Permissioned lb pair", () => {
    let baseKeypair: KeyPairSigner;

    let pairKey: Address;
    let pair: DLMM;
    let customFeeOwnerPosition: Address;

    let customFeeOwnerPositionFeeOwner: KeyPairSigner;
    let customFeeOwnerPositionOwner: KeyPairSigner;

    let normalPosition: KeyPairSigner;
    const normalPositionOwner = adminKeypair.address;

    const btcInAmount = 1n * 10n ** BigInt(btcDecimal);
    const usdcInAmount = 24000n * 10n ** BigInt(usdcDecimal);

    beforeAll(async () => {
      baseKeypair = await generateKeyPairSigner();
      customFeeOwnerPositionFeeOwner = await generateKeyPairSigner();
      customFeeOwnerPositionOwner = await generateKeyPairSigner();
      normalPosition = await generateKeyPairSigner();

      svm.airdrop(
        customFeeOwnerPositionOwner.address,
        lamports(2n * LAMPORTS_PER_SOL),
      );

      const feeBps = 50;
      const protocolFeeBps = 50;

      try {
        const operatorPda = await createWhitelistOperator(
          svm,
          adminKeypair,
          operatorKeypair.address,
          [OperatorPermission.InitializePermissionedPool],
          programId,
        );

        [pairKey] = await derivePermissionLbPair(
          baseKeypair.address,
          BTC,
          USDC,
          DEFAULT_BIN_STEP,
          programId,
        );

        const [reserveX] = await deriveReserve(BTC, pairKey, programId);
        const [reserveY] = await deriveReserve(USDC, pairKey, programId);

        const [oracle] = await deriveOracle(pairKey, programId);
        const [eventAuthority] = await deriveEventAuthority(programId);

        const [baseFactor, basePowerFactor] = computeBaseFactorFromFeeBps(
          DEFAULT_BIN_STEP,
          feeBps,
        );

        const initPermissionPairIx = getInitializePermissionLbPairInstruction(
          {
            base: baseKeypair,
            lbPair: pairKey,
            binArrayBitmapExtension: null,
            tokenMintX: BTC,
            tokenMintY: USDC,
            reserveX,
            reserveY,
            oracle,
            signer: operatorKeypair,
            tokenBadgeX: null,
            tokenBadgeY: null,
            tokenProgramX: TOKEN_PROGRAM_ADDRESS,
            tokenProgramY: TOKEN_PROGRAM_ADDRESS,
            eventAuthority,
            program: programId,
            operator: operatorPda,
            payer: operatorKeypair,
            ixData: {
              activeId: DEFAULT_ACTIVE_ID,
              binStep: DEFAULT_BIN_STEP,
              baseFactor,
              baseFeePowerFactor: basePowerFactor,
              activationType: ActivationType.Slot,
              padding0: 0,
              concreteFunctionType: ConcreteFunctionType.LimitOrder,
              collectFeeMode: 0,
            },
          },
          { programAddress: programId },
        );

        await sendTransaction(svm, [initPermissionPairIx], operatorKeypair);

        pair = await DLMM.create(rpc, pairKey, {
          cluster: "localhost",
        });

        const pairState = pair.lbPair;
        expect(pairState.pairType).toBe(PairType.Permissioned);
      } catch (error) {
        console.log(error);
        throw error;
      }
    });

    it("initialize position and add liquidity both side", async () => {
      const baseKeypair = await generateKeyPairSigner();
      const width = Number(DEFAULT_BIN_PER_POSITION);
      const lowerBinId = DEFAULT_ACTIVE_ID - width / 2;

      [customFeeOwnerPosition] = await getProgramDerivedAddress({
        programAddress: pair.programAddress,
        seeds: [
          "position",
          getAddressEncoder().encode(pair.pubkey),
          getAddressEncoder().encode(baseKeypair.address),
          getI32Encoder().encode(lowerBinId),
          getU32Encoder().encode(width),
        ],
      });

      const operatorTokenX = await getOrCreateAssociatedTokenAccount(
        svm,
        adminKeypair,
        BTC,
        adminKeypair.address,
      );

      const ownerTokenX = await getOrCreateAssociatedTokenAccount(
        svm,
        adminKeypair,
        BTC,
        customFeeOwnerPositionOwner.address,
      );

      await transfer(
        svm,
        adminKeypair,
        BTC,
        operatorTokenX,
        ownerTokenX,
        adminKeypair,
        1n,
        btcDecimal,
      );

      console.log("Initialize position by operator");

      const [eventAuthority] = await deriveEventAuthority(programId);

      const initializePositionByOperatorIx =
        getInitializePositionByOperatorInstruction(
          {
            lbPair: pair.pubkey,
            position: customFeeOwnerPosition,
            base: baseKeypair,
            operator: adminKeypair,
            operatorTokenX,
            ownerTokenX,
            owner: customFeeOwnerPositionOwner.address,
            eventAuthority,
            program: programId,
            payer: adminKeypair,
            lowerBinId,
            width,
            feeOwner: customFeeOwnerPositionFeeOwner.address,
            lockReleasePoint: 0n,
          },
          { programAddress: programId },
        );

      await sendTransaction(
        svm,
        [initializePositionByOperatorIx],
        adminKeypair,
      ).catch((e) => {
        console.error(e);
        throw e;
      });

      await pair.refetchStates();

      const position = (await fetchPositionV2(rpc, customFeeOwnerPosition))
        .data;

      console.log("Add liquidity by strategy");

      let addLiquidityTx = await pair.addLiquidityByStrategy({
        positionPubKey: customFeeOwnerPosition,
        totalXAmount: 0n,
        totalYAmount: usdcInAmount,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: position.lowerBinId,
          maxBinId: pair.lbPair.activeId - 1,
        },
        user: adminKeypair,
        slippage: 0,
      });

      await sendTransaction(svm, addLiquidityTx.instructions, adminKeypair);

      addLiquidityTx = await pair.addLiquidityByStrategy({
        positionPubKey: customFeeOwnerPosition,
        totalXAmount: btcInAmount,
        totalYAmount: 0n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: pair.lbPair.activeId,
          maxBinId: position.upperBinId,
        },
        user: adminKeypair,
        slippage: 0,
      });

      await pair.refetchStates();
    });

    it("Normal position add only buy side", async () => {
      const minBinId = pair.lbPair.activeId - Number(DEFAULT_BIN_PER_POSITION);
      const maxBinId = pair.lbPair.activeId - 1;

      const initPositionAddLiquidityTx =
        await pair.initializePositionAndAddLiquidityByStrategy({
          positionPubKey: normalPosition,
          totalXAmount: 0n,
          totalYAmount: usdcInAmount,
          strategy: {
            strategyType: StrategyType.Spot,
            maxBinId,
            minBinId,
          },
          user: adminKeypair,
          slippage: 0,
        });

      await sendTransaction(
        svm,
        initPositionAddLiquidityTx.instructions,
        adminKeypair,
      );

      const positionAccount = await fetchEncodedAccount(
        rpc,
        normalPosition.address,
      );
      assertAccountExists(positionAccount);

      const position = wrapPosition(normalPosition.address, positionAccount);

      const lowerBinId = position.lowerBinId();
      const upperBinId = position.upperBinId();
      const share = position.liquidityShares();

      for (let i = lowerBinId; i <= upperBinId; i++) {
        const idx = i - lowerBinId;
        if (i < pair.lbPair.activeId) {
          expect(share[idx] === 0n).toBeFalsy();
        } else {
          expect(share[idx] === 0n).toBeTruthy();
        }
      }
    });

    it("update activation point", async () => {
      const currentSlot = svm.getClock().slot;
      const activationPoint = currentSlot + 10n;
      try {
        const rawTx = await pair.setActivationPoint(
          currentSlot + 10n,
          operatorKeypair,
        );
        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          operatorKeypair,
        );

        console.log("Update activation point", txHash);
        expect(txHash).not.toBeNull();
      } catch (error) {
        console.log(error);
        throw error;
      }

      await pair.refetchStates();

      const pairState = pair.lbPair;
      expect(pairState.activationPoint === activationPoint).toBeTruthy();
    });

    it("normal position add liquidity both side with full position width after activation", async () => {
      await pair.refetchStates();
      const currentSlot = svm.getClock().slot;
      if (currentSlot < pair.lbPair.activationPoint) {
        advanceSlotsBy(svm, Number(pair.lbPair.activationPoint - currentSlot));
      }
      await pair.refetchStates();

      const positionV2 = (await fetchPositionV2(rpc, normalPosition.address))
        .data;

      const addLiquidityTx = await pair.addLiquidityByStrategy({
        positionPubKey: normalPosition.address,
        totalXAmount: btcInAmount,
        totalYAmount: usdcInAmount,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: positionV2.lowerBinId,
          maxBinId: positionV2.upperBinId,
        },
        user: adminKeypair,
        slippage: 0,
      });

      await sendTransaction(svm, addLiquidityTx.instructions, adminKeypair);

      const positionAccount = await fetchEncodedAccount(
        rpc,
        normalPosition.address,
      );
      assertAccountExists(positionAccount);

      const position = wrapPosition(normalPosition.address, positionAccount);

      const lowerBinId = position.lowerBinId();
      const upperBinId = position.upperBinId();
      const share = position.liquidityShares();

      for (let i = lowerBinId; i <= upperBinId; i++) {
        const idx = i - lowerBinId;
        expect(share[idx] === 0n).toBeFalsy();
      }
    });

    it("remove liquidity from position with custom owner, capital to position owner, but fee to fee owner", async () => {
      const activeBinArrayIdx = binIdToBinArrayIndex(pair.lbPair.activeId);
      const [activeBinArray] = await deriveBinArray(
        pair.pubkey,
        activeBinArrayIdx,
        pair.programAddress,
      );

      let swapTx = await pair.swap({
        inAmount: 10000000n,
        outToken: USDC,
        minOutAmount: 0n,
        user: adminKeypair,
        inToken: BTC,
        lbPair: pair.pubkey,
        binArraysPubkey: [activeBinArray],
      });

      await sendTransaction(svm, swapTx.instructions, adminKeypair);

      swapTx = await pair.swap({
        inAmount: 100n * 10n ** BigInt(usdcDecimal),
        outToken: BTC,
        minOutAmount: 0n,
        user: adminKeypair,
        inToken: USDC,
        lbPair: pair.pubkey,
        binArraysPubkey: [activeBinArray],
      });

      await sendTransaction(svm, swapTx.instructions, adminKeypair);

      const ownerTokenXAta = await getAssociatedTokenAddress(
        pair.tokenX.publicKey,
        customFeeOwnerPositionOwner.address,
      );
      const ownerTokenYAta = await getAssociatedTokenAddress(
        pair.tokenY.publicKey,
        customFeeOwnerPositionOwner.address,
      );
      const feeOwnerTokenXAta = await getAssociatedTokenAddress(
        pair.tokenX.publicKey,
        customFeeOwnerPositionFeeOwner.address,
      );
      const feeOwnerTokenYAta = await getAssociatedTokenAddress(
        pair.tokenY.publicKey,
        customFeeOwnerPositionFeeOwner.address,
      );

      const [
        beforeOwnerTokenX,
        beforeOwnerTokenY,
        beforeFeeOwnerTokenX,
        beforeFeeOwnerTokenY,
      ] = [
        getBalance(svm, ownerTokenXAta),
        getBalance(svm, ownerTokenYAta),
        getBalance(svm, feeOwnerTokenXAta),
        getBalance(svm, feeOwnerTokenYAta),
      ];

      const positionV2 = (await fetchPositionV2(rpc, customFeeOwnerPosition))
        .data;

      const removeLiquidityTx = await pair.removeLiquidity({
        user: customFeeOwnerPositionOwner,
        fromBinId: positionV2.lowerBinId,
        toBinId: positionV2.upperBinId,
        position: customFeeOwnerPosition,
        bps: 10_000,
        shouldClaimAndClose: true,
      });

      for (const tx of removeLiquidityTx) {
        const txHash = await sendTransaction(
          svm,
          tx.instructions,
          customFeeOwnerPositionOwner,
        );
        console.log(txHash);
      }

      const [
        afterOwnerTokenX,
        afterOwnerTokenY,
        afterFeeOwnerTokenX,
        afterFeeOwnerTokenY,
      ] = [
        getBalance(svm, ownerTokenXAta),
        getBalance(svm, ownerTokenYAta),
        getBalance(svm, feeOwnerTokenXAta),
        getBalance(svm, feeOwnerTokenYAta),
      ];

      expect(Number(afterOwnerTokenX - beforeOwnerTokenX)).toBeGreaterThan(0);
      expect(Number(afterOwnerTokenY - beforeOwnerTokenY)).toBeGreaterThan(0);
      expect(
        Number(afterFeeOwnerTokenX - beforeFeeOwnerTokenX),
      ).toBeGreaterThan(0);
      expect(
        Number(afterFeeOwnerTokenY - beforeFeeOwnerTokenY),
      ).toBeGreaterThan(0);
    });

    it("remove liquidity from position, capital and fee to position owner", async () => {
      await pair.refetchStates();

      const positionState = await pair
        .getPositionsByUserAndLbPair(normalPositionOwner)
        .then((positions) => {
          return positions.userPositions.find(
            (p) => p.publicKey === normalPosition.address,
          );
        });

      const fullAmountX = new Decimal(
        positionState.positionData.feeX.toString(),
      )
        .add(positionState.positionData.totalXAmount)
        .floor();

      const fullAmountY = new Decimal(
        positionState.positionData.feeY.toString(),
      )
        .add(positionState.positionData.totalYAmount)
        .floor();

      const ownerTokenXAta = await getAssociatedTokenAddress(
        pair.tokenX.publicKey,
        normalPositionOwner,
      );
      const ownerTokenYAta = await getAssociatedTokenAddress(
        pair.tokenY.publicKey,
        normalPositionOwner,
      );

      const [beforeOwnerTokenX, beforeOwnerTokenY] = [
        getBalance(svm, ownerTokenXAta),
        getBalance(svm, ownerTokenYAta),
      ];

      const positionV2 = (await fetchPositionV2(rpc, normalPosition.address))
        .data;

      const removeLiquidityTx = await pair.removeLiquidity({
        user: adminKeypair,
        fromBinId: positionV2.lowerBinId,
        toBinId: positionV2.upperBinId,
        position: normalPosition.address,
        bps: 10_000,
        shouldClaimAndClose: true,
      });

      for (const tx of removeLiquidityTx) {
        const txHash = await sendTransaction(
          svm,
          tx.instructions,
          adminKeypair,
        );
        console.log(txHash);
      }

      const [afterOwnerTokenX, afterOwnerTokenY] = [
        getBalance(svm, ownerTokenXAta),
        getBalance(svm, ownerTokenYAta),
      ];

      const amountX = afterOwnerTokenX - beforeOwnerTokenX;
      const amountY = afterOwnerTokenY - beforeOwnerTokenY;

      expect(fullAmountX.toString()).toBe(amountX.toString());
      expect(fullAmountY.toString()).toBe(amountY.toString());
    });
  });

  it("create LB pair", async () => {
    try {
      const rawTx = await DLMM.createLbPair(
        rpc,
        adminKeypair,
        BTC,
        USDC,
        DEFAULT_BIN_STEP,
        DEFAULT_BASE_FACTOR,
        presetParamPda,
        DEFAULT_ACTIVE_ID,
        { cluster: "localhost" },
      );
      const txHash = await sendTransaction(
        svm,
        rawTx.instructions,
        adminKeypair,
      );
      expect(txHash).not.toBeNull();
      console.log("Create LB pair", txHash);
    } catch (error) {
      console.log(error);
      throw error;
    }
  });

  it("fetch all preset parameter", async () => {
    const { presetParameter } = await DLMM.getAllPresetParameters(rpc, {
      cluster: "localhost",
    });

    expect(presetParameter.length).toBeGreaterThan(0);
  });

  it("create LB pair with bitmap extension", async () => {
    try {
      const rawTx = await DLMM.createLbPair(
        rpc,
        adminKeypair,
        NATIVE_MINT,
        USDC,
        DEFAULT_BIN_STEP,
        DEFAULT_BASE_FACTOR_2,
        presetParamPda2,
        ACTIVE_ID_OUT_OF_RANGE,
        { cluster: "localhost" },
      );
      const txHash = await sendTransaction(
        svm,
        rawTx.instructions,
        adminKeypair,
      );
      expect(txHash).not.toBeNull();
      console.log("Create LB pair with bitmap extension", txHash);
    } catch (error) {
      console.log("🚀 ~ it ~ error:", error);
    }
  });

  it("create LBCLMM instance", async () => {
    [lbClmm] = await DLMM.createMultiple(rpc, [lbPairPubkey], {
      cluster: "localhost",
    });
    expect(lbClmm).not.toBeNull();
    expect(lbClmm).toBeInstanceOf(DLMM);
    expect(lbClmm.tokenX.publicKey).toBe(BTC);
    expect(lbClmm.tokenY.publicKey).toBe(USDC);

    lbClmm = await DLMM.create(rpc, lbPairPubkey, {
      cluster: "localhost",
    });
    expect(lbClmm).not.toBeNull();
    expect(lbClmm).toBeInstanceOf(DLMM);
    expect(lbClmm.tokenX.publicKey).toBe(BTC);
    expect(lbClmm.tokenY.publicKey).toBe(USDC);
  });

  it("create LBCLMM instance with bitmap extension", async () => {
    [lbClmmWithBitMapExt] = await DLMM.createMultiple(
      rpc,
      [lbPairWithBitMapExtPubkey],
      { cluster: "localhost" },
    );
    expect(lbClmmWithBitMapExt).not.toBeNull();
    expect(lbClmmWithBitMapExt).toBeInstanceOf(DLMM);
    expect(lbClmmWithBitMapExt.tokenX.publicKey).toBe(NATIVE_MINT);
    expect(lbClmmWithBitMapExt.tokenY.publicKey).toBe(USDC);

    lbClmmWithBitMapExt = await DLMM.create(rpc, lbPairWithBitMapExtPubkey, {
      cluster: "localhost",
    });
    expect(lbClmmWithBitMapExt).not.toBeNull();
    expect(lbClmmWithBitMapExt).toBeInstanceOf(DLMM);
    expect(lbClmmWithBitMapExt.tokenX.publicKey).toBe(NATIVE_MINT);
    expect(lbClmmWithBitMapExt.tokenY.publicKey).toBe(USDC);
  });

  it("fetch created lb pair", async () => {
    expect(lbClmm.lbPair).not.toBeNull();
    expect(lbClmm.lbPair.tokenXMint).toBe(BTC);
    expect(lbClmm.lbPair.tokenYMint).toBe(USDC);
    expect(lbClmm.lbPair.activeId).toBe(DEFAULT_ACTIVE_ID);
    expect(lbClmm.lbPair.binStep).toBe(DEFAULT_BIN_STEP);
  });

  it("fetch all lb pair", async () => {
    const lbPairs = await DLMM.getLbPairs(rpc, { cluster: "localhost" });
    expect(lbPairs.length).toBeGreaterThan(0);
    expect(
      lbPairs.find((lps) => lps.publicKey == lbPairPubkey),
    ).not.toBeUndefined();
  });

  it("initialize position and add liquidity to non exists bin arrays", async () => {
    await lbClmm.refetchStates();
    const btcInAmount = 1n * 10n ** BigInt(btcDecimal);
    const usdcInAmount = 24000n * 10n ** BigInt(usdcDecimal);

    const minBinId = lbClmm.lbPair.activeId - 5;
    const maxBinId = lbClmm.lbPair.activeId + 5;

    const rawTx = await lbClmm.initializePositionAndAddLiquidityByStrategy({
      user: adminKeypair,
      positionPubKey: positionKeypair,
      totalXAmount: btcInAmount,
      totalYAmount: usdcInAmount,
      strategy: {
        minBinId,
        maxBinId,
        strategyType: StrategyType.Curve,
      },
    });

    const txHash = await sendTransaction(svm, rawTx.instructions, adminKeypair);
    expect(txHash).not.toBeNull();
    console.log("Create bin arrays, position, and add liquidity", txHash);

    const positionState = (await fetchPositionV2(rpc, positionKeypair.address))
      .data;

    const lbPairPositionsMap = await DLMM.getAllLbPairPositionsByUser(
      rpc,
      adminKeypair.address,
      {
        cluster: "localhost",
      },
    );
    const positions = lbPairPositionsMap.get(lbPairPubkey);
    const position = positions.lbPairPositionsData.find(
      ({ publicKey }) => publicKey === positionKeypair.address,
    );
    const { positionData } = position;

    expect(+positionData.totalXAmount).toBeLessThan(Number(btcInAmount));

    assertAmountWithPrecision(
      +positionData.totalXAmount,
      Number(btcInAmount),
      5,
    );
    expect(+positionData.totalYAmount).toBeLessThan(Number(usdcInAmount));
    assertAmountWithPrecision(
      +positionData.totalYAmount,
      Number(usdcInAmount),
      5,
    );

    expect(positionData.positionBinData.length).toBe(
      positionState.upperBinId - positionState.lowerBinId + 1,
    );

    const positionBinWithLiquidity = positionData.positionBinData.filter(
      (p) => p.positionLiquidity != "0",
    );
    expect(positionBinWithLiquidity.length).toBe(maxBinId - minBinId + 1);
  });

  it("get user positions in pool", async () => {
    const positions = await lbClmm.getPositionsByUserAndLbPair(
      adminKeypair.address,
    );
    expect(positions.userPositions.length).toBeGreaterThan(0);
    expect(
      positions.userPositions.find(
        (ps) => ps.publicKey == positionKeypair.address,
      ),
    ).not.toBeUndefined();
  });

  it("get user positions by token address", async () => {
    const positionsByToken = await DLMM.getPositionsByUserAndTokenAddress(
      rpc,
      adminKeypair.address,
      BTC,
      {
        cluster: "localhost",
      },
    );

    // Pool containing BTC should be included
    const positions = positionsByToken.get(lbPairPubkey);
    expect(positions).not.toBeUndefined();
    expect(
      positions.lbPairPositionsData.find(
        ({ publicKey }) => publicKey === positionKeypair.address,
      ),
    ).not.toBeUndefined();

    // Every returned pool must contain the requested token mint
    for (const [, positionInfo] of positionsByToken) {
      const containsToken =
        positionInfo.lbPair.tokenXMint === BTC ||
        positionInfo.lbPair.tokenYMint === BTC;
      expect(containsToken).toBe(true);
    }

    // A mint the user has no positions for should yield an empty map
    const emptyPositions = await DLMM.getPositionsByUserAndTokenAddress(
      rpc,
      adminKeypair.address,
      (await generateKeyPairSigner()).address,
      {
        cluster: "localhost",
      },
    );
    expect(emptyPositions.size).toBe(0);
  });

  it("get user limit orders by token address", async () => {
    // Every returned pool must contain the requested token mint
    const limitOrdersByToken = await DLMM.getLimitOrdersByUserAndTokenAddress(
      rpc,
      adminKeypair.address,
      BTC,
      {
        cluster: "localhost",
      },
    );

    for (const [, limitOrderInfo] of limitOrdersByToken) {
      const containsToken =
        limitOrderInfo.lbPair.tokenXMint === BTC ||
        limitOrderInfo.lbPair.tokenYMint === BTC;
      expect(containsToken).toBe(true);
      expect(Array.isArray(limitOrderInfo.limitOrders)).toBe(true);
    }

    // A mint the user has no limit orders for should yield an empty map
    const emptyLimitOrders = await DLMM.getLimitOrdersByUserAndTokenAddress(
      rpc,
      adminKeypair.address,
      (await generateKeyPairSigner()).address,
      {
        cluster: "localhost",
      },
    );
    expect(emptyLimitOrders.size).toBe(0);
  });

  describe("getPositionsByUserAndLbPair with GetPositionsOpt", () => {
    const additionalPositions: Address[] = [];
    const NUM_ADDITIONAL_POSITIONS = 4; // Create 4 more positions (total 5 with existing one)

    beforeAll(async () => {
      // Create additional positions to test chunking
      console.log(
        `Creating ${NUM_ADDITIONAL_POSITIONS} additional positions for chunking test...`,
      );

      for (let i = 0; i < NUM_ADDITIONAL_POSITIONS; i++) {
        const newPositionKeypair = await generateKeyPairSigner();

        // Each position covers different bin ranges
        const minBinId = lbClmm.lbPair.activeId - 15 - i * 5;
        const maxBinId = lbClmm.lbPair.activeId - 5 - i * 5;

        const btcAmount = 100n * 10n ** BigInt(btcDecimal);
        const usdcAmount = 2400n * 10n ** BigInt(usdcDecimal);

        try {
          const rawTx =
            await lbClmm.initializePositionAndAddLiquidityByStrategy({
              user: adminKeypair,
              positionPubKey: newPositionKeypair,
              totalXAmount: btcAmount,
              totalYAmount: usdcAmount,
              strategy: {
                minBinId,
                maxBinId,
                strategyType: StrategyType.Spot,
              },
            });

          await sendTransaction(svm, rawTx.instructions, adminKeypair);

          additionalPositions.push(newPositionKeypair.address);
          console.log(
            `Created additional position ${i + 1}/${NUM_ADDITIONAL_POSITIONS}`,
          );
        } catch (error) {
          console.log(error);
          throw error;
        }

        await lbClmm.refetchStates();
      }

      console.log(
        `Successfully created ${additionalPositions.length} additional positions`,
      );
    });

    it("should fetch positions with callback and verify chunking", async () => {
      const chunkSize = 2;
      const callbackData: {
        accountsCount: number;
        progress: ChunkCallbackInfo;
      }[] = [];

      const opt: GetPositionsOpt = {
        chunkSize,
        onChunkFetched: (accounts, progress) => {
          callbackData.push({
            accountsCount: accounts.length,
            progress: { ...progress },
          });
          console.log(
            `Chunk ${progress.chunksLoaded}/${progress.totalChunks}: ` +
              `${accounts.length} accounts, ${progress.accountsLoaded}/${progress.totalAccounts} total`,
          );
        },
        isParallelExecution: false,
      };

      const result = await lbClmm.getPositionsByUserAndLbPair(
        adminKeypair.address,
        opt,
      );

      // Should have positions (original + additional)
      const totalPositions = 1 + additionalPositions.length;
      expect(result.userPositions.length).toBe(totalPositions);

      // Should have multiple chunks
      const expectedChunks = Math.ceil(totalPositions / chunkSize);
      expect(callbackData.length).toBe(expectedChunks);

      // Verify progress info
      for (let i = 0; i < callbackData.length; i++) {
        const { progress, accountsCount } = callbackData[i];
        expect(accountsCount).toBeLessThanOrEqual(chunkSize);
        expect(progress.chunksLoaded).toBe(i + 1);
        expect(progress.totalChunks).toBe(expectedChunks);
        expect(progress.totalAccounts).toBe(totalPositions);
      }

      // Final callback should show all accounts loaded
      const lastCallback = callbackData[callbackData.length - 1];
      expect(lastCallback.progress.accountsLoaded).toBe(totalPositions);

      console.log("\n=== Chunking Proof ===");
      console.log(`Total positions: ${totalPositions}`);
      console.log(`Chunk size: ${chunkSize}`);
      console.log(`Number of chunks: ${callbackData.length}`);
      console.log("=====================\n");
    });

    it("should accumulate progress correctly in sequential mode", async () => {
      const chunkSize = 1;
      const progressHistory: ChunkCallbackInfo[] = [];

      const opt: GetPositionsOpt = {
        chunkSize,
        onChunkFetched: (_, progress) => {
          progressHistory.push({ ...progress });
        },
        isParallelExecution: false,
      };

      const result = await lbClmm.getPositionsByUserAndLbPair(
        adminKeypair.address,
        opt,
      );

      const totalPositions = result.userPositions.length;
      expect(progressHistory.length).toBe(totalPositions);

      // Verify cumulative progress
      for (let i = 0; i < progressHistory.length; i++) {
        const progress = progressHistory[i];
        expect(progress.chunksLoaded).toBe(i + 1);
        expect(progress.accountsLoaded).toBe(i + 1);
        expect(progress.totalChunks).toBe(totalPositions);
        expect(progress.totalAccounts).toBe(totalPositions);
      }
    });

    it("should return same positions for sequential and parallel execution", async () => {
      const chunkSize = 2;

      const sequentialResult = await lbClmm.getPositionsByUserAndLbPair(
        adminKeypair.address,
        { chunkSize, isParallelExecution: false },
      );

      const parallelResult = await lbClmm.getPositionsByUserAndLbPair(
        adminKeypair.address,
        { chunkSize, isParallelExecution: true },
      );

      expect(sequentialResult.userPositions.length).toBe(
        parallelResult.userPositions.length,
      );

      const sequentialPubkeys = new Set(
        sequentialResult.userPositions.map((p) => p.publicKey),
      );
      const parallelPubkeys = new Set(
        parallelResult.userPositions.map((p) => p.publicKey),
      );

      expect(sequentialPubkeys).toEqual(parallelPubkeys);
    });

    it("should handle chunkSize larger than total positions", async () => {
      const chunkSize = 1000;
      let callbackCount = 0;

      const opt: GetPositionsOpt = {
        chunkSize,
        onChunkFetched: (accounts, progress) => {
          callbackCount++;
          expect(progress.totalChunks).toBe(1);
        },
        isParallelExecution: false,
      };

      const result = await lbClmm.getPositionsByUserAndLbPair(
        adminKeypair.address,
        opt,
      );

      expect(callbackCount).toBe(1);
      expect(result.userPositions.length).toBeGreaterThan(0);
    });

    it("should not call callback for user with no positions", async () => {
      const randomUser = (await generateKeyPairSigner()).address;
      let callbackCalled = false;

      const opt: GetPositionsOpt = {
        chunkSize: 2,
        onChunkFetched: () => {
          callbackCalled = true;
        },
      };

      const result = await lbClmm.getPositionsByUserAndLbPair(randomUser, opt);

      expect(result.userPositions.length).toBe(0);
      expect(callbackCalled).toBe(false);
    });

    it("should return valid position data in callbacks", async () => {
      const chunkSize = 2;
      const callbackPubkeys: string[] = [];

      const opt: GetPositionsOpt = {
        chunkSize,
        onChunkFetched: (accounts) => {
          accounts.forEach((acc) => {
            expect(isAddress(acc.pubkey)).toBe(true);
            expect(acc.account).toBeDefined();
            expect(acc.account.data).toBeDefined();
            callbackPubkeys.push(acc.pubkey);
          });
        },
        isParallelExecution: false,
      };

      const result = await lbClmm.getPositionsByUserAndLbPair(
        adminKeypair.address,
        opt,
      );

      expect(callbackPubkeys.length).toBe(result.userPositions.length);

      // Verify no duplicates
      const uniquePubkeys = new Set(callbackPubkeys);
      expect(uniquePubkeys.size).toBe(callbackPubkeys.length);

      // Verify result matches callback data
      const resultPubkeys = result.userPositions.map((p) => p.publicKey);
      expect(resultPubkeys.sort()).toEqual(callbackPubkeys.sort());
    });
  });

  it("fetch all bin arrays of the lb pair", async () => {
    const binArrays = await lbClmm.getBinArrays();
    for (const binArray of binArrays) {
      expect(binArray.account.lbPair).toBe(lbPairPubkey);
    }

    const { userPositions } = await lbClmm.getPositionsByUserAndLbPair(
      adminKeypair.address,
    );
    expect(userPositions.length).toBeGreaterThan(0);

    userPositions.forEach((position) => {
      expect(position.positionData.positionBinData.length).toBeGreaterThan(0);
    });
  });

  describe("Swap within active bin", () => {
    describe("Swap exact in", () => {
      let btcInAmount: bigint;
      let usdcInAmount: bigint;
      let quotedOutAmount: bigint;
      let actualOutAmount: bigint;
      let binArraysPubkeyForSwap: Address[];

      beforeEach(async () => {
        await lbClmm.refetchStates();
      });

      it("quote X -> Y", async () => {
        const bins = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId,
          lbClmm.lbPair.activeId,
        );

        const activeBin = bins.bins.pop();

        const btcAmountToSwapHalfUsdcOfActiveBin = BigInt(
          Math.trunc(
            Number(activeBin.yAmount / 2n) / Number.parseFloat(activeBin.price),
          ),
        );

        btcInAmount = btcAmountToSwapHalfUsdcOfActiveBin;

        const binArrays = await lbClmm.getBinArrays();
        const { fee, outAmount, priceImpact, protocolFee, binArraysPubkey } =
          lbClmm.swapQuote(btcInAmount, true, 0, binArrays);
        expect(outAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        // Swap within active bin has no price impact
        expect(priceImpact.isZero()).toBeTruthy();
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedOutAmount = outAmount;
      });

      it("swap X -> Y", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swap({
          inAmount: btcInAmount,
          outToken: USDC,
          minOutAmount: 0n,
          user: adminKeypair,
          inToken: BTC,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });
        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        );
        expect(txHash).not.toBeNull();
        console.log("Swap X -> Y", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc < beforeBtc).toBeTruthy();
        expect(afterUsdc > beforeUsdc).toBeTruthy();

        actualOutAmount = afterUsdc - beforeUsdc;
      });

      it("quote matches actual swap result (X -> Y)", () => {
        expect(actualOutAmount.toString()).toBe(quotedOutAmount.toString());
      });

      it("quote Y -> X", async () => {
        const bins = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId,
          lbClmm.lbPair.activeId,
        );

        const activeBin = bins.bins.pop();

        const usdcAmountToSwapHalfBtcOfActiveBin = BigInt(
          Math.trunc(
            Number(activeBin.xAmount / 2n) * Number.parseFloat(activeBin.price),
          ),
        );

        usdcInAmount = usdcAmountToSwapHalfBtcOfActiveBin;
        const binArrays = await lbClmm.getBinArrays();
        const { fee, outAmount, priceImpact, protocolFee, binArraysPubkey } =
          lbClmm.swapQuote(usdcInAmount, false, 0, binArrays);
        expect(outAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        // Swap within active bin has no price impact
        expect(priceImpact.isZero()).toBeTruthy();
        // TODO: Now we disable protocol we. Re-enable it back later.
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedOutAmount = outAmount;
      });

      it("swap Y -> X", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swap({
          inAmount: usdcInAmount,
          outToken: BTC,
          minOutAmount: 0n,
          user: adminKeypair,
          inToken: USDC,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });
        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        );
        expect(txHash).not.toBeNull();
        console.log("Swap Y -> X", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc > beforeBtc).toBeTruthy();
        expect(afterUsdc < beforeUsdc).toBeTruthy();

        actualOutAmount = afterBtc - beforeBtc;
      });

      it("quote matches actual swap result (Y -> X)", () => {
        expect(actualOutAmount.toString()).toBe(quotedOutAmount.toString());
      });
    });

    describe("Swap exact out", () => {
      let outAmount: bigint;
      let quotedInAmount: bigint;
      let binArraysPubkeyForSwap: Address[];
      let quotedMaxInAmount: bigint;
      let quotedInFee: bigint;
      let actualOutAmount: bigint;
      let actualInAmount: bigint;

      beforeEach(async () => {
        await lbClmm.refetchStates();
      });

      it("quote X -> Y", async () => {
        outAmount = 0n;
        const bins = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId,
          lbClmm.lbPair.activeId,
        );

        const activeBin = bins.bins.pop();
        const halfTokenYAmount = activeBin.yAmount / 2n;
        outAmount = halfTokenYAmount;
        const binArrays = await lbClmm.getBinArrays();

        const {
          fee,
          inAmount,
          maxInAmount,
          protocolFee,
          binArraysPubkey,
          priceImpact,
        } = lbClmm.swapQuoteExactOut(outAmount, true, 5, binArrays);

        expect(inAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);
        expect(priceImpact.toNumber()).toBe(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedMaxInAmount = maxInAmount;
        quotedInFee = fee;
        quotedInAmount = inAmount;
      });

      it("swap X -> Y", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swapExactOut({
          maxInAmount: quotedMaxInAmount + quotedInFee,
          inToken: BTC,
          outToken: USDC,
          outAmount,
          user: adminKeypair,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });

        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        );

        expect(txHash).not.toBeNull();
        console.log("Swap X -> Y", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc < beforeBtc).toBeTruthy();
        expect(afterUsdc > beforeUsdc).toBeTruthy();

        actualOutAmount = afterUsdc - beforeUsdc;
        actualInAmount = beforeBtc - afterBtc;
      });

      it("quote matches actual swap result (X -> Y)", () => {
        expect(actualOutAmount.toString()).toBe(outAmount.toString());
        expect(actualInAmount.toString()).toBe(quotedInAmount.toString());
      });

      it("quote Y -> X", async () => {
        outAmount = 0n;
        const bins = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId,
          lbClmm.lbPair.activeId,
        );

        const activeBin = bins.bins.pop();
        const halfTokenXAmount = activeBin.xAmount / 2n;
        outAmount = halfTokenXAmount;
        const binArrays = await lbClmm.getBinArrays();

        const {
          fee,
          inAmount,
          maxInAmount,
          protocolFee,
          binArraysPubkey,
          priceImpact,
        } = lbClmm.swapQuoteExactOut(outAmount, false, 5, binArrays);

        expect(inAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);
        expect(priceImpact.toNumber()).toBe(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedMaxInAmount = maxInAmount;
        quotedInFee = fee;
        quotedInAmount = inAmount;
      });

      it("swap Y -> X", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swapExactOut({
          maxInAmount: quotedMaxInAmount + quotedInFee,
          inToken: USDC,
          outToken: BTC,
          outAmount,
          user: adminKeypair,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });

        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        ).catch((err) => {
          console.error(err);
          throw err;
        });

        expect(txHash).not.toBeNull();
        console.log("Swap Y -> X", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc > beforeBtc).toBeTruthy();
        expect(afterUsdc < beforeUsdc).toBeTruthy();

        actualOutAmount = afterBtc - beforeBtc;
        actualInAmount = beforeUsdc - afterUsdc;
      });

      it("quote matches actual swap result (Y -> X)", () => {
        expect(actualOutAmount.toString()).toBe(outAmount.toString());
        expect(actualInAmount.toString()).toBe(quotedInAmount.toString());
      });
    });
  });

  describe("Swap with 2 bin", () => {
    describe("Swap exact in", () => {
      let btcInAmount: bigint;
      let usdcInAmount: bigint;
      let quotedOutAmount: bigint;
      let actualOutAmount: bigint;
      let binArraysPubkeyForSwap: Address[];

      beforeEach(async () => {
        await lbClmm.refetchStates();
      });

      it("quote X -> Y", async () => {
        const bins = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId - 1,
          lbClmm.lbPair.activeId,
        );

        const beforeActiveBin = bins.bins.pop();
        const activeBin = bins.bins.pop();

        const btcAmountToCrossBin =
          Number(activeBin.yAmount) / Number.parseFloat(activeBin.price) +
          Number(beforeActiveBin.yAmount / 2n) /
            Number.parseFloat(activeBin.price);

        btcInAmount = BigInt(Math.trunc(btcAmountToCrossBin + 1));

        const binArrays = await lbClmm.getBinArrays();
        const { fee, outAmount, priceImpact, protocolFee, binArraysPubkey } =
          lbClmm.swapQuote(btcInAmount, true, 0, binArrays);
        expect(outAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        // Swap with crossing bins has price impact
        expect(!priceImpact.isZero()).toBeTruthy();
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedOutAmount = outAmount;
      });

      it("swap X -> Y", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swap({
          inAmount: btcInAmount,
          outToken: USDC,
          minOutAmount: 0n,
          user: adminKeypair,
          inToken: BTC,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });
        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        );
        expect(txHash).not.toBeNull();
        console.log("Swap X -> Y", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc < beforeBtc).toBeTruthy();
        expect(afterUsdc > beforeUsdc).toBeTruthy();

        actualOutAmount = afterUsdc - beforeUsdc;
      });

      it("quote matches actual swap result (X -> Y)", () => {
        expect(actualOutAmount.toString()).toBe(quotedOutAmount.toString());
      });

      it("quote Y -> X", async () => {
        const bins = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId,
          lbClmm.lbPair.activeId + 1,
        );

        const activeBin = bins.bins.pop();
        const afterActiveBin = bins.bins.pop();

        const usdcAmountToCrossBin =
          Number(activeBin.xAmount) * Number.parseFloat(activeBin.price) +
          Number(afterActiveBin.xAmount / 2n) *
            Number.parseFloat(afterActiveBin.price);
        usdcInAmount = BigInt(Math.trunc(usdcAmountToCrossBin + 1));

        const binArrays = await lbClmm.getBinArrays();
        const { fee, outAmount, priceImpact, protocolFee, binArraysPubkey } =
          lbClmm.swapQuote(usdcInAmount, false, 0, binArrays);
        expect(outAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        // Swap with crossing bins has price impact
        expect(!priceImpact.isZero()).toBeTruthy();
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedOutAmount = outAmount;
      });

      it("swap Y -> X", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swap({
          inAmount: usdcInAmount,
          outToken: BTC,
          minOutAmount: 0n,
          user: adminKeypair,
          inToken: USDC,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });
        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        );
        expect(txHash).not.toBeNull();
        console.log("Swap Y -> X", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc > beforeBtc).toBeTruthy();
        expect(afterUsdc < beforeUsdc).toBeTruthy();

        actualOutAmount = afterBtc - beforeBtc;
      });

      it("quote matches actual swap result (Y -> X)", () => {
        expect(actualOutAmount.toString()).toBe(quotedOutAmount.toString());
      });
    });

    describe("Swap exact out", () => {
      let outAmount: bigint;
      let quotedInAmount: bigint;
      let binArraysPubkeyForSwap: Address[];
      let quotedMaxInAmount: bigint;
      let quotedInFee: bigint;
      let actualOutAmount: bigint;
      let actualInAmount: bigint;

      beforeEach(async () => {
        await lbClmm.refetchStates();
      });

      it("quote X -> Y", async () => {
        outAmount = 0n;
        const { bins } = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId - 1,
          lbClmm.lbPair.activeId,
        );

        const sortedBins = bins.sort((a, b) => b.binId - a.binId);

        const activeBin = sortedBins.pop();
        outAmount = outAmount + activeBin.yAmount;
        const beforeActiveBin = sortedBins.pop();
        outAmount = outAmount + beforeActiveBin.yAmount / 2n;

        const binArrays = await lbClmm.getBinArrays();

        const {
          fee,
          inAmount,
          maxInAmount,
          protocolFee,
          binArraysPubkey,
          priceImpact,
        } = lbClmm.swapQuoteExactOut(outAmount, true, 5, binArrays);

        expect(inAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);
        expect(priceImpact.toNumber()).toBeGreaterThan(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedMaxInAmount = maxInAmount;
        quotedInFee = fee;
        quotedInAmount = inAmount;
      });

      it("swap X -> Y", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swapExactOut({
          maxInAmount: quotedMaxInAmount + quotedInFee,
          inToken: BTC,
          outToken: USDC,
          outAmount,
          user: adminKeypair,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });

        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        );

        expect(txHash).not.toBeNull();
        console.log("Swap X -> Y", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc < beforeBtc).toBeTruthy();
        expect(afterUsdc > beforeUsdc).toBeTruthy();

        actualOutAmount = afterUsdc - beforeUsdc;
        actualInAmount = beforeBtc - afterBtc;
      });

      it("quote matches actual swap result (X -> Y)", () => {
        expect(actualOutAmount.toString()).toBe(outAmount.toString());
        expect(actualInAmount.toString()).toBe(quotedInAmount.toString());
      });

      it("quote Y -> X", async () => {
        outAmount = 0n;
        const { bins } = await lbClmm.getBinsBetweenLowerAndUpperBound(
          lbClmm.lbPair.activeId,
          lbClmm.lbPair.activeId + 1,
        );

        const sortedBins = bins.sort((a, b) => a.binId - b.binId);

        const activeBin = sortedBins.pop();
        outAmount = outAmount + activeBin.xAmount;
        const afterActiveBin = sortedBins.pop();
        outAmount = outAmount + afterActiveBin.xAmount / 2n;

        const binArrays = await lbClmm.getBinArrays();

        const {
          fee,
          inAmount,
          maxInAmount,
          protocolFee,
          binArraysPubkey,
          priceImpact,
        } = lbClmm.swapQuoteExactOut(outAmount, false, 5, binArrays);

        expect(inAmount.toString()).not.toEqual("0");
        expect(fee.toString()).not.toEqual("0");
        expect(Number(protocolFee)).toBeGreaterThan(0);
        expect(binArraysPubkey.length).toBeGreaterThan(0);
        expect(priceImpact.toNumber()).toBeGreaterThan(0);

        binArraysPubkeyForSwap = binArraysPubkey;
        quotedMaxInAmount = maxInAmount;
        quotedInFee = fee;
        quotedInAmount = inAmount;
      });

      it("swap Y -> X", async () => {
        const [beforeBtc, beforeUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        const rawTx = await lbClmm.swapExactOut({
          maxInAmount: quotedMaxInAmount + quotedInFee,
          inToken: USDC,
          outToken: BTC,
          outAmount,
          user: adminKeypair,
          lbPair: lbPairPubkey,
          binArraysPubkey: binArraysPubkeyForSwap,
        });

        const txHash = await sendTransaction(
          svm,
          rawTx.instructions,
          adminKeypair,
        );

        expect(txHash).not.toBeNull();
        console.log("Swap Y -> X", txHash);

        const [afterBtc, afterUsdc] = [
          getBalance(svm, userBTC),
          getBalance(svm, userUSDC),
        ];

        expect(afterBtc > beforeBtc).toBeTruthy();
        expect(afterUsdc < beforeUsdc).toBeTruthy();

        actualOutAmount = afterBtc - beforeBtc;
        actualInAmount = beforeUsdc - afterUsdc;
      });

      it("quote matches actual swap result (Y -> X)", () => {
        expect(actualOutAmount.toString()).toBe(outAmount.toString());
        expect(actualInAmount.toString()).toBe(quotedInAmount.toString());
      });
    });
  });
});

describe("SDK Test with Mainnet RPC", () => {
  let mainnetRpc: string =
    process.env.RPC || "https://api.mainnet-beta.solana.com";
  let rpc: ReturnType<typeof createSolanaRpc>;

  beforeAll(async () => {
    rpc = createSolanaRpc(mainnetRpc);
  });

  it("quote X -> Y with maxExtraBinArrays", async () => {
    const pair = address("5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6");
    const lbPair = await DLMM.create(rpc, pair);
    const swapForY = true;
    const inAmount = BigInt(1 * 10 ** 9);
    const allowedSlippage = 2;
    const isPartialFill = false;

    const binArrays = await lbPair.getBinArrayForSwap(swapForY);
    expect(binArrays.length).toBeGreaterThan(1);
    let quote = lbPair.swapQuote(
      inAmount,
      swapForY,
      allowedSlippage,
      binArrays,
      isPartialFill,
      0,
    );
    expect(quote.binArraysPubkey.length).toEqual(1);
    const binArrayToSwapPubkey = quote.binArraysPubkey[0];
    const binArrayToSwap = (await fetchBinArray(rpc, binArrayToSwapPubkey))
      .data;

    quote = lbPair.swapQuote(
      inAmount,
      swapForY,
      allowedSlippage,
      binArrays,
      isPartialFill,
      3,
    );
    expect(quote.binArraysPubkey.length).toEqual(4);

    // expect binArrays are in correct order
    expect(quote.binArraysPubkey[0]).toEqual(binArrayToSwapPubkey);

    let lastBinArrayIdx = binArrayToSwap.index;
    for (let i = 1; i < binArrays.length; i++) {
      let assertBinArrayPubkey = quote.binArraysPubkey[i];

      const assertBinArray = (await fetchBinArray(rpc, assertBinArrayPubkey))
        .data;
      if (swapForY) {
        expect(assertBinArray.index).toEqual(lastBinArrayIdx - 1n);
      } else {
        expect(assertBinArray.index).toEqual(lastBinArrayIdx + 1n);
      }

      lastBinArrayIdx = assertBinArray.index;
    }
  });

  it("quote Y -> X with maxExtraBinArrays", async () => {
    const pair = address("5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6");
    const lbPair = await DLMM.create(rpc, pair);
    const swapForY = true;
    const inAmount = BigInt(1_000 * 10 ** 6);
    const allowedSlippage = 2;
    const isPartialFill = false;

    const binArrays = await lbPair.getBinArrayForSwap(swapForY);
    expect(binArrays.length).toBeGreaterThan(1);
    let quote = lbPair.swapQuote(
      inAmount,
      swapForY,
      allowedSlippage,
      binArrays,
      isPartialFill,
      0,
    );
    expect(quote.binArraysPubkey.length).toEqual(1);

    const binArrayToSwapPubkey = quote.binArraysPubkey[0];
    const binArrayToSwap = (await fetchBinArray(rpc, binArrayToSwapPubkey))
      .data;

    quote = lbPair.swapQuote(
      inAmount,
      swapForY,
      allowedSlippage,
      binArrays,
      isPartialFill,
      3,
    );
    expect(quote.binArraysPubkey.length).toEqual(4);

    // expect binArrays are in correct order
    expect(quote.binArraysPubkey[0]).toEqual(binArrayToSwapPubkey);

    let lastBinArrayIdx = binArrayToSwap.index;
    for (let i = 1; i < binArrays.length; i++) {
      let assertBinArrayPubkey = quote.binArraysPubkey[i];

      const assertBinArray = (await fetchBinArray(rpc, assertBinArrayPubkey))
        .data;
      if (swapForY) {
        expect(assertBinArray.index).toEqual(lastBinArrayIdx - 1n);
      } else {
        expect(assertBinArray.index).toEqual(lastBinArrayIdx + 1n);
      }

      lastBinArrayIdx = assertBinArray.index;
    }
  });
});
