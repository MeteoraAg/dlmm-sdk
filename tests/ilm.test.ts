import { generateKeyPairSigner, lamports, type Address } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import Decimal from "decimal.js";
import type { LiteSVM } from "litesvm";
import { LBCLMM_PROGRAM_IDS } from "../src/constants";
import {
  deriveCustomizablePermissionlessLbPair,
  deriveTokenBadge,
} from "../src/helpers";
import { DLMM } from "../src/dlmm";
import { ActivationType } from "../src/types";
import {
  fetchAllPositionV2,
  getInitializeTokenBadgeInstruction,
} from "../src/generated";
import {
  createExtraAccountMetaListAndCounter,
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
  TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
  createWhitelistOperator,
  OperatorPermission,
} from "./helpers";

const admin = LOCAL_ADMIN_KEYPAIR;
const operatorKeypair = await generateKeyPairSigner();

const positionOwner = await generateKeyPairSigner();
const feeOwner = await generateKeyPairSigner();
const lockDuration = BigInt(86400 * 31);

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

beforeAll(() => {
  svm = initializeSVM();
  rpc = createSvmRpc(svm);
});

describe("ILM test", () => {
  describe("WEN", () => {
    let baseKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    const wenDecimal = 5;
    const usdcDecimal = 6;
    const feeBps = 500;

    let WEN: Address;
    let USDC: Address;
    let userWEN: Address;
    let pairKey: Address;
    let pair: DLMM;

    const toLamportMultiplier = new Decimal(10 ** (usdcDecimal - wenDecimal));

    const minPrice = 0.000001;
    const maxPrice = 0.00003;
    const binStep = 100;
    const curvature = 0.6;
    const seedAmount = 200_000_000_000n;

    const minBinId = DLMM.getBinIdFromPrice(
      new Decimal(minPrice).mul(toLamportMultiplier),
      binStep,
      false,
    );

    beforeAll(async () => {
      baseKeypair = await generateKeyPairSigner();

      WEN = await createMint(svm, admin, wenDecimal);

      USDC = await createMint(svm, admin, usdcDecimal);

      userWEN = await getOrCreateAssociatedTokenAccount(
        svm,
        admin,
        WEN,
        admin.address,
      );

      await getOrCreateAssociatedTokenAccount(svm, admin, USDC, admin.address);

      await mintTo(
        svm,
        admin,
        WEN,
        admin,
        admin.address,
        200_000_000_000n * 10n ** BigInt(wenDecimal),
      );

      await mintTo(
        svm,
        admin,
        USDC,
        admin,
        admin.address,
        1_000_000_000n * 10n ** BigInt(usdcDecimal),
      );

      const slot = svm.getClock().slot;
      const activationPoint = slot + 100n;

      const rawTx = await DLMM.createCustomizablePermissionlessLbPair(
        rpc,
        binStep,
        WEN,
        USDC,
        minBinId,
        feeBps,
        ActivationType.Slot,
        false, // No alpha vault. Set to true the program will deterministically whitelist the alpha vault to swap before the pool start trading. Check: https://github.com/MeteoraAg/alpha-vault-sdk initialize{Prorata|Fcfs}Vault method to create the alpha vault.
        admin,
        activationPoint,
        false,
        undefined,
        undefined,
        {
          cluster: "localhost",
        },
      );

      await sendTransaction(svm, rawTx.instructions, admin);

      [pairKey] = await deriveCustomizablePermissionlessLbPair(
        WEN,
        USDC,
        programAddress,
      );

      pair = await DLMM.create(rpc, pairKey, {
        cluster: "localhost",
      });
    });

    it("seed liquidity", async () => {
      const currentSlot = svm.getClock().slot;

      const lockReleaseSlot = lockDuration + currentSlot;

      const {
        sendPositionOwnerTokenProveIxs,
        initializeBinArraysAndPositionIxs,
        addLiquidityIxs,
      } = await pair.seedLiquidity(
        positionOwner.address,
        seedAmount,
        curvature,
        minPrice,
        maxPrice,
        baseKeypair,
        admin,
        feeOwner.address,
        admin,
        lockReleaseSlot,
        true,
      );

      {
        await sendTransaction(svm, sendPositionOwnerTokenProveIxs, admin);
      }

      // Initialize all bin array and position, transaction order can be in sequence or not
      {
        for (const groupIx of initializeBinArraysAndPositionIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const beforeTokenXBalance = getBalance(svm, userWEN);

      {
        // Deposit to positions created in above step. The add liquidity order can be in sequence or not.
        for (const groupIx of addLiquidityIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const afterTokenXBalance = getBalance(svm, userWEN);

      const actualDepositedAmount = beforeTokenXBalance - afterTokenXBalance;
      expect(actualDepositedAmount.toString()).toEqual(seedAmount.toString());

      const positions = await pair.getPositionsByUserAndLbPair(
        positionOwner.address,
      );

      const positionKeys = positions.userPositions.map((p) => p.publicKey);
      const positionStates = (await fetchAllPositionV2(rpc, positionKeys)).map(
        (p) => p.data,
      );

      for (const state of positionStates) {
        expect(state.feeOwner).toBe(feeOwner.address);
        expect(state.owner).toBe(positionOwner.address);
        expect(state.lockReleasePoint.toString()).toBe(
          lockReleaseSlot.toString(),
        );
      }
    });
  });

  describe("Shaky", () => {
    let baseKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    const sharkyDecimal = 6;
    const usdcDecimal = 6;
    const feeBps = 250;

    let SHARKY: Address;
    let USDC: Address;
    let userSHAKY: Address;
    let pairKey: Address;
    let pair: DLMM;

    const toLamportMultiplier = new Decimal(
      10 ** (usdcDecimal - sharkyDecimal),
    );

    const minPrice = 0.5;
    const maxPrice = 1.62;
    const binStep = 80;
    const curvature = 1;
    const seedAmount = 5_000_000_000_000n;

    const minBinId = DLMM.getBinIdFromPrice(
      new Decimal(minPrice).mul(toLamportMultiplier),
      binStep,
      false,
    );

    beforeAll(async () => {
      baseKeypair = await generateKeyPairSigner();

      SHARKY = await createMint(svm, admin, sharkyDecimal);

      USDC = await createMint(svm, admin, usdcDecimal);

      userSHAKY = await getOrCreateAssociatedTokenAccount(
        svm,
        admin,
        SHARKY,
        admin.address,
      );

      await getOrCreateAssociatedTokenAccount(svm, admin, USDC, admin.address);

      await mintTo(
        svm,
        admin,
        SHARKY,
        admin,
        admin.address,
        200_000_000_000n * 10n ** BigInt(sharkyDecimal),
      );

      await mintTo(
        svm,
        admin,
        USDC,
        admin,
        admin.address,
        1_000_000_000n * 10n ** BigInt(usdcDecimal),
      );

      const slot = svm.getClock().slot;
      const activationPoint = slot + 100n;

      const rawTx = await DLMM.createCustomizablePermissionlessLbPair(
        rpc,
        binStep,
        SHARKY,
        USDC,
        minBinId,
        feeBps,
        ActivationType.Slot,
        false, // No alpha vault. Set to true the program will deterministically whitelist the alpha vault to swap before the pool start trading. Check: https://github.com/MeteoraAg/alpha-vault-sdk initialize{Prorata|Fcfs}Vault method to create the alpha vault.
        admin,
        activationPoint,
        false,
        undefined,
        undefined,
        {
          cluster: "localhost",
        },
      );

      await sendTransaction(svm, rawTx.instructions, admin);

      [pairKey] = await deriveCustomizablePermissionlessLbPair(
        SHARKY,
        USDC,
        programAddress,
      );

      pair = await DLMM.create(rpc, pairKey, {
        cluster: "localhost",
      });
    });

    it("seed liquidity", async () => {
      const currentSlot = svm.getClock().slot;

      const lockReleaseSlot = currentSlot + lockDuration;

      const {
        sendPositionOwnerTokenProveIxs,
        initializeBinArraysAndPositionIxs,
        addLiquidityIxs,
      } = await pair.seedLiquidity(
        positionOwner.address,
        seedAmount,
        curvature,
        minPrice,
        maxPrice,
        baseKeypair,
        admin,
        feeOwner.address,
        admin,
        lockReleaseSlot,
        true,
      );

      {
        await sendTransaction(svm, sendPositionOwnerTokenProveIxs, admin);
      }

      // Initialize all bin array and position, transaction order can be in sequence or not
      {
        for (const groupIx of initializeBinArraysAndPositionIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const beforeTokenXBalance = getBalance(svm, userSHAKY);

      {
        // Deposit to positions created in above step. The add liquidity order can be in sequence or not.
        for (const groupIx of addLiquidityIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const afterTokenXBalance = getBalance(svm, userSHAKY);

      const actualDepositedAmount = beforeTokenXBalance - afterTokenXBalance;
      expect(actualDepositedAmount.toString()).toEqual(seedAmount.toString());

      const positions = await pair.getPositionsByUserAndLbPair(
        positionOwner.address,
      );

      const positionKeys = positions.userPositions.map((p) => p.publicKey);
      const positionStates = (await fetchAllPositionV2(rpc, positionKeys)).map(
        (p) => p.data,
      );

      for (const state of positionStates) {
        expect(state.feeOwner).toBe(feeOwner.address);
        expect(state.owner).toBe(positionOwner.address);
        expect(state.lockReleasePoint.toString()).toBe(
          lockReleaseSlot.toString(),
        );
      }
    });
  });

  describe("Token 2022", () => {
    let baseKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    const dummyDecimal = 6;
    const usdcDecimal = 6;
    const feeBps = 250;

    const transferFeeBps = 500; // 5%
    const maxFee = BigInt(100_000) * BigInt(10 ** dummyDecimal);

    let DUMMYKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    let DUMMY: Address;
    let USDC: Address;
    let pairKey: Address;
    let pair: DLMM;

    const toLamportMultiplier = new Decimal(10 ** (usdcDecimal - dummyDecimal));

    const minPrice = 0.5;
    const maxPrice = 1.62;
    const binStep = 80;
    const curvature = 1;
    const seedAmount = 5_000_000_000_000n;

    const minBinId = DLMM.getBinIdFromPrice(
      new Decimal(minPrice).mul(toLamportMultiplier),
      binStep,
      false,
    );

    beforeAll(async () => {
      baseKeypair = await generateKeyPairSigner();
      DUMMYKeypair = await generateKeyPairSigner();
      DUMMY = DUMMYKeypair.address;

      svm.airdrop(operatorKeypair.address, lamports(10n * LAMPORTS_PER_SOL));

      await createToken2022Mint(
        svm,
        admin,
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
        dummyDecimal,
        DUMMYKeypair,
      );

      await createExtraAccountMetaListAndCounter(svm, admin, DUMMY);

      USDC = await createMint(svm, admin, usdcDecimal);

      await getOrCreateAssociatedTokenAccount(
        svm,
        admin,
        DUMMY,
        admin.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      );

      await mintTo(
        svm,
        admin,
        DUMMY,
        admin,
        admin.address,
        BigInt(10_000_000_000_000) * BigInt(10 ** dummyDecimal),
        TOKEN_2022_PROGRAM_ADDRESS,
      );

      await getOrCreateAssociatedTokenAccount(svm, admin, USDC, admin.address);

      await mintTo(
        svm,
        admin,
        USDC,
        admin,
        admin.address,
        1_000_000_000n * 10n ** BigInt(usdcDecimal),
      );

      const [dummyTokenBadge] = await deriveTokenBadge(DUMMY, programAddress);

      const operatorPda = await createWhitelistOperator(
        svm,
        admin,
        operatorKeypair.address,
        [OperatorPermission.InitializeTokenBadge],
        programAddress,
      );

      const initTokenBadgeIx = getInitializeTokenBadgeInstruction(
        {
          tokenBadge: dummyTokenBadge,
          signer: operatorKeypair,
          tokenMint: DUMMY,
          operator: operatorPda,
          payer: operatorKeypair,
          systemProgram: SYSTEM_PROGRAM_ADDRESS,
        },
        { programAddress },
      );

      await sendTransaction(svm, [initTokenBadgeIx], operatorKeypair);

      const slot = svm.getClock().slot;
      const activationPoint = slot + 100n;

      const rawTx = await DLMM.createCustomizablePermissionlessLbPair2(
        rpc,
        binStep,
        DUMMY,
        USDC,
        minBinId,
        feeBps,
        ActivationType.Slot,
        false, // No alpha vault. Set to true the program will deterministically whitelist the alpha vault to swap before the pool start trading. Check: https://github.com/MeteoraAg/alpha-vault-sdk initialize{Prorata|Fcfs}Vault method to create the alpha vault.
        admin,
        activationPoint,
        false,
        undefined,
        undefined,
        {
          cluster: "localhost",
        },
      );

      await sendTransaction(svm, rawTx.instructions, admin);

      [pairKey] = await deriveCustomizablePermissionlessLbPair(
        DUMMY,
        USDC,
        programAddress,
      );

      pair = await DLMM.create(rpc, pairKey, {
        cluster: "localhost",
      });
    });

    it("seed liquidity", async () => {
      const currentSlot = svm.getClock().slot;

      const lockReleaseSlot = currentSlot + lockDuration;

      const {
        sendPositionOwnerTokenProveIxs,
        initializeBinArraysAndPositionIxs,
        addLiquidityIxs,
      } = await pair.seedLiquidity(
        positionOwner.address,
        seedAmount,
        curvature,
        minPrice,
        maxPrice,
        baseKeypair,
        admin,
        feeOwner.address,
        admin,
        lockReleaseSlot,
        true,
      );

      {
        await sendTransaction(svm, sendPositionOwnerTokenProveIxs, admin);
      }

      // Initialize all bin array and position, transaction order can be in sequence or not
      {
        for (const groupIx of initializeBinArraysAndPositionIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const beforeTokenXBalance = getBalance(svm, pair.lbPair.reserveX);

      {
        // Deposit to positions created in above step. The add liquidity order can be in sequence or not.
        for (const groupIx of addLiquidityIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const afterTokenXBalance = getBalance(svm, pair.lbPair.reserveX);

      const actualDepositedAmount = afterTokenXBalance - beforeTokenXBalance;
      expect(actualDepositedAmount.toString()).toEqual(seedAmount.toString());

      const positions = await pair.getPositionsByUserAndLbPair(
        positionOwner.address,
      );

      const positionKeys = positions.userPositions.map((p) => p.publicKey);
      const positionStates = (await fetchAllPositionV2(rpc, positionKeys)).map(
        (p) => p.data,
      );

      for (const state of positionStates) {
        expect(state.feeOwner).toBe(feeOwner.address);
        expect(state.owner).toBe(positionOwner.address);
        expect(state.lockReleasePoint.toString()).toBe(
          lockReleaseSlot.toString(),
        );
      }
    });
  });
});

describe("Edge test", () => {
  describe("Thin liquidity at the beginning of the curve", () => {
    let baseKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    let feePayerKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    const tokenDecimal = 8;
    const usdcDecimal = 6;
    const feeBps = 500;

    let TOKEN: Address;
    let USDC: Address;
    let userTOKEN: Address;
    let pairKey: Address;
    let pair: DLMM;

    const toLamportMultiplier = new Decimal(10 ** (usdcDecimal - tokenDecimal));

    const minPrice = 0.0001;
    const maxPrice = 0.006966448211669921;
    const binStep = 100;
    const curvature = 0.4;
    const seedAmount = BigInt("19600000") * BigInt(10 ** tokenDecimal);

    const minBinId = DLMM.getBinIdFromPrice(
      new Decimal(minPrice).mul(toLamportMultiplier),
      binStep,
      false,
    );

    beforeAll(async () => {
      baseKeypair = await generateKeyPairSigner();
      feePayerKeypair = await generateKeyPairSigner();

      svm.airdrop(feePayerKeypair.address, lamports(10n * LAMPORTS_PER_SOL));

      TOKEN = await createMint(svm, admin, tokenDecimal);

      USDC = await createMint(svm, admin, usdcDecimal);

      userTOKEN = await getOrCreateAssociatedTokenAccount(
        svm,
        admin,
        TOKEN,
        admin.address,
      );

      await getOrCreateAssociatedTokenAccount(svm, admin, USDC, admin.address);

      await mintTo(
        svm,
        admin,
        TOKEN,
        admin,
        admin.address,
        100_000_000_000n * 10n ** BigInt(tokenDecimal),
      );

      await mintTo(
        svm,
        admin,
        USDC,
        admin,
        admin.address,
        1_000_000_000n * 10n ** BigInt(usdcDecimal),
      );

      const slot = svm.getClock().slot;
      const activationPoint = slot + 100n;

      const rawTx = await DLMM.createCustomizablePermissionlessLbPair2(
        rpc,
        binStep,
        TOKEN,
        USDC,
        minBinId,
        feeBps,
        ActivationType.Slot,
        false, // No alpha vault. Set to true the program will deterministically whitelist the alpha vault to swap before the pool start trading. Check: https://github.com/MeteoraAg/alpha-vault-sdk initialize{Prorata|Fcfs}Vault method to create the alpha vault.
        admin,
        activationPoint,
        false,
        undefined,
        undefined,
        {
          cluster: "localhost",
        },
      );

      await sendTransaction(svm, rawTx.instructions, admin);

      [pairKey] = await deriveCustomizablePermissionlessLbPair(
        TOKEN,
        USDC,
        programAddress,
      );

      pair = await DLMM.create(rpc, pairKey, {
        cluster: "localhost",
      });
    });

    it("throws for a bin below the minimum liquidity when asked to", async () => {
      const currentSlot = svm.getClock().slot;

      await expect(
        pair.seedLiquidity(
          positionOwner.address,
          seedAmount,
          curvature,
          minPrice,
          maxPrice,
          baseKeypair,
          feePayerKeypair,
          feeOwner.address,
          admin,
          lockDuration + currentSlot,
          true,
          true,
        ),
      ).rejects.toThrow(
        /^Deposit of bin -?\d+ is below the minimum liquidity$/,
      );
    });

    it("seed liquidity", async () => {
      const currentSlot = svm.getClock().slot;

      const lockReleaseSlot = lockDuration + currentSlot;

      const {
        sendPositionOwnerTokenProveIxs,
        initializeBinArraysAndPositionIxs,
        addLiquidityIxs,
      } = await pair.seedLiquidity(
        positionOwner.address,
        seedAmount,
        curvature,
        minPrice,
        maxPrice,
        baseKeypair,
        feePayerKeypair,
        feeOwner.address,
        admin,
        lockReleaseSlot,
        true,
      );

      {
        await sendTransaction(svm, sendPositionOwnerTokenProveIxs, admin);
      }

      // Initialize all bin array and position, transaction order can be in sequence or not
      {
        for (const groupIx of initializeBinArraysAndPositionIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const beforeTokenXBalance = getBalance(svm, userTOKEN);

      {
        // Deposit to positions created in above step. The add liquidity order can be in sequence or not.
        for (const groupIx of addLiquidityIxs) {
          await sendTransaction(svm, groupIx, admin);
        }
      }

      const afterTokenXBalance = getBalance(svm, userTOKEN);

      const actualDepositedAmount = beforeTokenXBalance - afterTokenXBalance;

      expect(actualDepositedAmount.toString()).toEqual(seedAmount.toString());

      const positions = await pair.getPositionsByUserAndLbPair(
        positionOwner.address,
      );

      const positionKeys = positions.userPositions.map((p) => p.publicKey);
      const positionStates = (await fetchAllPositionV2(rpc, positionKeys)).map(
        (p) => p.data,
      );

      for (const state of positionStates) {
        expect(state.feeOwner).toBe(feeOwner.address);
        expect(state.owner).toBe(positionOwner.address);
        expect(state.lockReleasePoint.toString()).toBe(
          lockReleaseSlot.toString(),
        );
      }
    });
  });
});
