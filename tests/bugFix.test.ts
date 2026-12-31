import {
  AccountRole,
  assertAccountExists,
  containsBytes,
  fetchEncodedAccount,
  generateKeyPairSigner,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import Decimal from "decimal.js";
import { Rent, type LiteSVM } from "litesvm";
import { vi } from "vitest";
import { DLMM } from "../src/dlmm";
import { binArraysToBeCreate, getBins } from "../src/services/bins";
import {
  ADMIN,
  BIN_ARRAY_DEFAULT_VERSION,
  CollectFeeMode,
  ConcreteFunctionType,
  DEFAULT_BIN_PER_POSITION,
  FunctionType,
  LBCLMM_PROGRAM_IDS,
  MAX_ACTIVE_BIN_SLIPPAGE,
  NATIVE_MINT,
} from "../src/constants";
import {
  binIdToBinArrayIndex,
  calculatePositionSize,
  deriveBinArray,
  deriveBinArrayBitmapExtension,
  deriveCustomizablePermissionlessLbPair,
  deriveEventAuthority,
  deriveLbPair,
  deriveLbPair2,
  deriveLbPairWithPresetParamWithIndexKey,
  derivePresetParameterWithIndex,
  deriveTokenBadge,
  encodePositionPermissions,
  getBinArrayLowerUpperBinId,
  getTokenDecimals,
  wrapPosition,
} from "../src/helpers";
import {
  calculateSpotDistribution,
  fromWeightDistributionToAmount,
  generateAmountForBinRange,
  getPriceOfBinByBinId,
  getQPriceFromId,
  toAmountsBothSideByStrategy,
} from "../src/math";
import { getExtraAccountMetasForTransferHook } from "../src/helpers";
import { pow } from "../src/math/u64x64";
import {
  ActivationType,
  type BinLiquidity,
  LimitOrderStatus,
  PositionPermission,
  ResizeSide,
  StrategyType,
} from "../src/types";
import {
  ADD_LIQUIDITY_BY_STRATEGY2_DISCRIMINATOR,
  decodeBinArray,
  fetchLbPair,
  fetchPositionV2,
  getAddLiquidityByStrategy2InstructionDataDecoder,
  getBinArrayDecoder,
  getGoToABinInstruction,
  getInitializeBinArrayBitmapExtensionInstruction,
  getLbPairDecoder,
  getLbPairEncoder,
  getPositionV2Decoder,
  getPositionV2Encoder,
  getPresetParameter2Encoder,
  getRebalanceLiquidityInstructionDataDecoder,
  INITIALIZE_BIN_ARRAY_DISCRIMINATOR,
  REBALANCE_LIQUIDITY_DISCRIMINATOR,
  type PositionV2,
} from "../src/generated";
import {
  advanceTimeBy,
  createAndFundWallet,
  createMint,
  createSvmRpc,
  createToken2022Mint,
  deriveExtraAccountMetaList,
  getBalance,
  getOrCreateAssociatedTokenAccount,
  initializeSVM,
  LAMPORTS_PER_SOL,
  LOCAL_ADMIN_KEYPAIR,
  mintTo,
  sendTransaction,
  TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
  swap,
} from "./helpers";

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];

async function createMintAndPair(
  mintA: KeyPairSigner | Address,
  mintB: KeyPairSigner | Address,
  keypair: KeyPairSigner,
  binStep = 10,
  activeId = 0,
  decimalsA = 9,
) {
  const mintAAddress = typeof mintA === "string" ? mintA : mintA.address;
  const mintBAddress = typeof mintB === "string" ? mintB : mintB.address;

  for (const mint of [mintA, mintB]) {
    if (typeof mint !== "string") {
      await createMint(svm, keypair, mint === mintA ? decimalsA : 9, mint);

      await getOrCreateAssociatedTokenAccount(
        svm,
        keypair,
        mint.address,
        keypair.address,
      );

      await mintTo(
        svm,
        keypair,
        mint.address,
        keypair,
        keypair.address,
        BigInt("1000000000000"),
      );
    }
  }

  const feeBps = 100;

  const initTx = await DLMM.createCustomizablePermissionlessLbPair2(
    rpc,
    binStep,
    mintAAddress,
    mintBAddress,
    activeId,
    feeBps,
    1,
    false,
    keypair,
    undefined,
    undefined,
    ConcreteFunctionType.LimitOrder,
    undefined,
    {
      cluster: "localhost",
    },
  );

  const [userTokenX] = await findAssociatedTokenPda({
    mint: mintAAddress,
    owner: keypair.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });

  const [userTokenY] = await findAssociatedTokenPda({
    mint: mintBAddress,
    owner: keypair.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });

  const initUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: keypair,
    ata: userTokenX,
    owner: keypair.address,
    mint: mintAAddress,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });

  const initUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
    payer: keypair,
    ata: userTokenY,
    owner: keypair.address,
    mint: mintBAddress,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });

  await sendTransaction(
    svm,
    [initUserTokenXIx, initUserTokenYIx, ...initTx.instructions],
    keypair,
  );

  const pairAddress = (
    await deriveCustomizablePermissionlessLbPair(
      mintAAddress,
      mintBAddress,
      programAddress,
    )
  )[0];

  return pairAddress;
}

async function readBins(dlmm: DLMM, minBinId: number, maxBinId: number) {
  const bins = new Map<number, { amountX: bigint; amountY: bigint }>();
  for (
    let index = binIdToBinArrayIndex(minBinId);
    index <= binIdToBinArrayIndex(maxBinId);
    index++
  ) {
    const [key] = await deriveBinArray(dlmm.pubkey, index, programAddress);
    const account = svm.getAccount(key);
    if (!account.exists) continue;
    const binArray = getBinArrayDecoder().decode(account.data);
    const [lower] = getBinArrayLowerUpperBinId(index);
    binArray.bins.forEach((bin, i) => bins.set(lower + i, bin));
  }
  return bins;
}

function patchPosition(position: Address, patch: Partial<PositionV2>) {
  const account = svm.getAccount(position);
  if (!account.exists) throw new Error("position not found");
  const state = getPositionV2Decoder().decode(account.data);
  svm.setAccount({
    ...account,
    data: new Uint8Array(getPositionV2Encoder().encode({ ...state, ...patch })),
  });
}

/** Runs `run` at the rent rate of mainnet, which is half the default of LiteSVM. */
async function withClusterRent(run: () => Promise<void>) {
  const rent = svm.getRent();
  svm.setRent(new Rent(2_575n, 1, 50));
  try {
    await run();
  } finally {
    svm.setRent(rent);
  }
}

async function newPair(
  user: KeyPairSigner,
  mintY: KeyPairSigner | Address,
  activeId = 0,
  decimalsX = 9,
  binStep = 10,
) {
  const mintX = await generateKeyPairSigner();
  const pairAddress = await createMintAndPair(
    mintX,
    mintY,
    user,
    binStep,
    activeId,
    decimalsX,
  );
  return DLMM.create(rpc, pairAddress, { cluster: "localhost" });
}

describe("Bug fixes", () => {
  beforeAll(() => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);
  });

  it("Rebalance wrap more tokens than needed", async () => {
    const user = await generateKeyPairSigner();

    svm.airdrop(user.address, lamports(5_000_000_000n));

    const mintA = await generateKeyPairSigner();
    const mintB = NATIVE_MINT;

    const pairAddress = await createMintAndPair(mintA, mintB, user);
    const dlmm = await DLMM.create(rpc, pairAddress, {
      cluster: "localhost",
    });

    const positionKeypair = await generateKeyPairSigner();

    const minBinId = dlmm.lbPair.activeId - 59;
    const maxBinId = dlmm.lbPair.activeId - 1;

    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      minBinId,
      maxBinId,
      user,
    });

    await sendTransaction(svm, initPositionTx.instructions, user);

    const addLiquidityTxs = await dlmm.addLiquidityByStrategyChunkable({
      positionPubKey: positionKeypair.address,
      totalXAmount: 0n,
      totalYAmount: BigInt(4e9),
      strategy: {
        minBinId,
        maxBinId,
        strategyType: StrategyType.Curve,
      },
      user,
      slippage: 0,
    });

    expect(addLiquidityTxs.length).toBe(1);

    const addLiquidityTx = addLiquidityTxs[0];

    await sendTransaction(svm, addLiquidityTx.instructions, user);
  });

  it("removeLiquidity with shouldClaimAndClose when fees exist in empty bins", async () => {
    const user = await generateKeyPairSigner();
    svm.airdrop(user.address, lamports(5_000_000_000n));

    const mintA = await generateKeyPairSigner();
    const mintB = await generateKeyPairSigner();

    const pairAddress = await createMintAndPair(mintA, mintB, user);
    const dlmm = await DLMM.create(rpc, pairAddress, {
      cluster: "localhost",
    });

    const positionKeypair = await generateKeyPairSigner();
    const minBinId = dlmm.lbPair.activeId - 5;
    const maxBinId = dlmm.lbPair.activeId + 5;

    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: positionKeypair,
      minBinId,
      maxBinId,
      user,
    });
    await sendTransaction(svm, initPositionTx.instructions, user);

    const addLiquidityTxs = await dlmm.addLiquidityByStrategyChunkable({
      positionPubKey: positionKeypair.address,
      totalXAmount: BigInt(100e9),
      totalYAmount: BigInt(100e9),
      strategy: {
        minBinId,
        maxBinId,
        strategyType: StrategyType.Spot,
      },
      user,
      slippage: 0,
    });
    for (const tx of addLiquidityTxs) {
      await sendTransaction(svm, tx.instructions, user);
    }

    await swap(svm, true, BigInt(10e9), dlmm, user);
    await swap(svm, false, BigInt(10e9), dlmm, user);

    // Ask side liquidity can be withdrawn only after the activation point has passed
    advanceTimeBy(svm, 1);

    await dlmm.refetchStates();
    const removeTxs = await dlmm.removeLiquidity({
      user,
      position: positionKeypair.address,
      fromBinId: minBinId,
      toBinId: maxBinId,
      bps: 10_000,
      shouldClaimAndClose: false,
    });
    for (const tx of removeTxs) {
      await sendTransaction(svm, tx.instructions, user);
    }

    await dlmm.refetchStates();
    const { userPositions } = await dlmm.getPositionsByUserAndLbPair(
      user.address,
    );
    const pos = userPositions.find(
      (p) => p.publicKey === positionKeypair.address,
    )!;
    expect(Number(pos.positionData.totalXAmount)).toBe(0);
    expect(Number(pos.positionData.totalYAmount)).toBe(0);

    const claimAndCloseTxs = await dlmm.removeLiquidity({
      user,
      position: positionKeypair.address,
      fromBinId: minBinId,
      toBinId: maxBinId,
      bps: 10_000,
      shouldClaimAndClose: true,
    });
    for (const tx of claimAndCloseTxs) {
      await sendTransaction(svm, tx.instructions, user);
    }

    const positionAccount = await fetchEncodedAccount(
      rpc,
      positionKeypair.address,
    );
    expect(positionAccount.exists).toBe(false);
  });

  it("removeLiquidity with shouldClaimAndClose closes an empty position", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());

    const positionPubKey = await generateKeyPairSigner();
    const initPositionTx = await dlmm.createEmptyPosition({
      positionPubKey,
      minBinId: -5,
      maxBinId: 5,
      user,
    });
    await sendTransaction(svm, initPositionTx.instructions, user);

    const removeLiquidityTxs = await dlmm.removeLiquidity({
      user,
      position: positionPubKey.address,
      fromBinId: -5,
      toBinId: 5,
      bps: 10_000,
      shouldClaimAndClose: true,
    });
    expect(removeLiquidityTxs.length).toBe(1);
    await sendTransaction(svm, removeLiquidityTxs[0].instructions, user);

    expect(
      (await fetchEncodedAccount(rpc, positionPubKey.address)).exists,
    ).toBe(false);
  });

  it("addLiquidityByStrategyChunkable keeps the position range when its transactions land out of order", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const minBinId = 0;
    const maxBinId = 5 * Number(DEFAULT_BIN_PER_POSITION) - 1;

    const positionPubKey = await generateKeyPairSigner();
    const initPositionTxs = await dlmm.createExtendedEmptyPosition(
      minBinId,
      maxBinId,
      positionPubKey,
      user,
    );
    await sendTransaction(svm, initPositionTxs.instructions, user);

    const addLiquidityTxs = await dlmm.addLiquidityByStrategyChunkable({
      positionPubKey: positionPubKey.address,
      totalXAmount: BigInt(100e9),
      totalYAmount: 0n,
      strategy: { minBinId, maxBinId, strategyType: StrategyType.Spot },
      user,
      slippage: 0,
    });
    expect(addLiquidityTxs.length).toBe(5);

    for (const index of [2, 4, 3, 1, 0]) {
      await sendTransaction(svm, addLiquidityTxs[index].instructions, user);

      const position = await fetchPositionV2(rpc, positionPubKey.address);
      expect(position.data.lowerBinId).toBe(minBinId);
      expect(position.data.upperBinId).toBe(maxBinId);
    }
  });

  it("a deposit with a slippage of 0 allows no active bin movement", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());

    const position = await generateKeyPairSigner();
    const deposit = {
      totalXAmount: BigInt(10e9),
      totalYAmount: BigInt(10e9),
      strategy: { minBinId: -5, maxBinId: 5, strategyType: StrategyType.Spot },
      user,
    };

    for (const [slippage, bins] of [
      [0, 0],
      [0.01, 1],
      [undefined, MAX_ACTIVE_BIN_SLIPPAGE],
    ] as const) {
      const { instructions } =
        await dlmm.initializePositionAndAddLiquidityByStrategy({
          ...deposit,
          positionPubKey: position,
          slippage,
        });
      const addLiquidityIx = instructions.find((ix) =>
        containsBytes(ix.data!, ADD_LIQUIDITY_BY_STRATEGY2_DISCRIMINATOR, 0),
      );
      const { liquidityParameter } =
        getAddLiquidityByStrategy2InstructionDataDecoder().decode(
          addLiquidityIx!.data!,
        );
      expect(liquidityParameter.maxActiveBinSlippage).toBe(bins);

      const [chunk] = await dlmm.addLiquidityByStrategyChunkable({
        ...deposit,
        positionPubKey: position.address,
        slippage,
      });
      const rebalanceIx = chunk.instructions.find((ix) =>
        containsBytes(ix.data!, REBALANCE_LIQUIDITY_DISCRIMINATOR, 0),
      );
      const { params } = getRebalanceLiquidityInstructionDataDecoder().decode(
        rebalanceIx!.data!,
      );
      expect(params.maxActiveBinSlippage).toBe(bins);
    }
  });

  it("getLimitOrder writes small amounts without an exponent", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());

    const limitOrder = await generateKeyPairSigner();
    const placeLimitOrderTx = await dlmm.placeLimitOrder({
      owner: user.address,
      sender: user,
      payer: user,
      limitOrder,
      params: {
        isAskSide: true,
        relativeBin: null,
        bins: [{ id: 0, amount: 100n }],
      },
    });
    await sendTransaction(svm, placeLimitOrderTx.instructions, user);

    const { limitOrderData } = await dlmm.getLimitOrder(limitOrder.address);
    expect(limitOrderData.limitOrderBinData[0].depositAmountX).toBe(
      "0.0000001",
    );
    expect(limitOrderData.totalDepositAmountX).toBe("0.0000001");
  });

  describe("matches the program", () => {
    const priceForBin = (binId: number, binStep = 10) =>
      (1 + binStep / 10_000) ** (binId - 0.5);

    async function createPair(binStep = 10) {
      const user = await generateKeyPairSigner();
      svm.airdrop(user.address, lamports(100_000_000_000n));
      const pairAddress = await createMintAndPair(
        await generateKeyPairSigner(),
        await generateKeyPairSigner(),
        user,
        binStep,
      );
      const dlmm = await DLMM.create(rpc, pairAddress, {
        cluster: "localhost",
      });
      return { user, dlmm };
    }

    async function addXLiquidity(
      dlmm: DLMM,
      user: KeyPairSigner,
      minBinId: number,
      maxBinId: number,
      totalYAmount = 0n,
    ) {
      const positionPubKey = await generateKeyPairSigner();
      const initTx = await dlmm.createEmptyPosition({
        positionPubKey,
        minBinId,
        maxBinId,
        user,
      });
      await sendTransaction(svm, initTx.instructions, user);
      const txs = await dlmm.addLiquidityByStrategyChunkable({
        positionPubKey: positionPubKey.address,
        totalXAmount: totalYAmount === 0n ? BigInt(10e9) : 0n,
        totalYAmount,
        strategy: { minBinId, maxBinId, strategyType: StrategyType.Spot },
        user,
        slippage: 0,
      });
      for (const tx of txs) {
        await sendTransaction(svm, tx.instructions, user);
      }
      await dlmm.refetchStates();
    }

    async function goToABin(dlmm: DLMM, binId: number, user: KeyPairSigner) {
      const [eventAuthority] = await deriveEventAuthority(programAddress);
      const ix = getGoToABinInstruction(
        {
          lbPair: dlmm.pubkey,
          binArrayBitmapExtension: undefined,
          fromBinArray: undefined,
          toBinArray: undefined,
          eventAuthority,
          program: programAddress,
          binId,
        },
        { programAddress },
      );
      await sendTransaction(svm, [ix], user);
    }

    it("pow returns zero at the maximum exponent", () => {
      const base = 1n << 64n;
      expect(pow(base + (base >> 10n), 0x80000)).toBe(0n);
      expect(pow(base + (base >> 10n), -0x80000)).toBe(0n);
    });

    it("syncWithMarketPrice moves the active bin when the program accepts it", async () => {
      const { user, dlmm } = await createPair();
      await addXLiquidity(dlmm, user, 10, 20);

      const blocked = priceForBin(15);
      expect(await dlmm.canSyncWithMarketPrice(blocked, 0)).toBe(false);
      const blockedTx = await dlmm.syncWithMarketPrice(blocked, user);
      await expect(
        sendTransaction(svm, blockedTx.instructions, user),
      ).rejects.toThrow();

      const free = priceForBin(-50);
      expect(await dlmm.canSyncWithMarketPrice(free, 0)).toBe(true);
      const tx = await dlmm.syncWithMarketPrice(free, user);
      await sendTransaction(svm, tx.instructions, user);
      expect((await fetchLbPair(rpc, dlmm.pubkey)).data.activeId).toBe(-50);
    });

    it("syncWithMarketPrice handles bin arrays that do not exist", async () => {
      const { user, dlmm } = await createPair();
      await addXLiquidity(dlmm, user, 140, 150);

      const target = priceForBin(100);
      expect(await dlmm.canSyncWithMarketPrice(target, 0)).toBe(true);
      const tx = await dlmm.syncWithMarketPrice(target, user);
      await sendTransaction(svm, tx.instructions, user);
      expect((await fetchLbPair(rpc, dlmm.pubkey)).data.activeId).toBe(100);
    });

    it("syncWithMarketPrice passes the bitmap extension when the target overflows the default bitmap", async () => {
      const { user, dlmm } = await createPair(1);

      const target = priceForBin(40000, 1);
      expect(await dlmm.canSyncWithMarketPrice(target, 0)).toBe(true);
      const tx = await dlmm.syncWithMarketPrice(target, user);
      await sendTransaction(svm, tx.instructions, user);
      expect((await fetchLbPair(rpc, dlmm.pubkey)).data.activeId).toBe(40000);
    });

    it("placeLimitOrder funds the order from the sender and records the owner", async () => {
      const { user, dlmm } = await createPair();
      advanceTimeBy(svm, 2);
      const owner = await generateKeyPairSigner();
      const limitOrder = await generateKeyPairSigner();

      const { instructions } = await dlmm.placeLimitOrder({
        owner: owner.address,
        sender: user,
        payer: user,
        limitOrder,
        params: {
          isAskSide: true,
          relativeBin: null,
          bins: [{ id: 1, amount: 1_000_000n }],
        },
      });
      await sendTransaction(svm, instructions, user);

      const orders = await dlmm.getLimitOrderByUserAndLbPair(owner.address);
      expect(orders.length).toBe(1);
    });

    it("placeLimitOrder and quoteCreateLimitOrder take the bins in any order", async () => {
      const { user, dlmm } = await createPair();
      advanceTimeBy(svm, 2);
      const bins = [3, 1, 2].map((id) => ({ id, amount: 1_000_000n }));
      const quote = await dlmm.quoteCreateLimitOrder({ bins });
      expect(quote.binArraysCount).toBe(1);

      const { instructions } = await dlmm.placeLimitOrder({
        owner: user.address,
        sender: user,
        payer: user,
        limitOrder: await generateKeyPairSigner(),
        params: {
          isAskSide: true,
          relativeBin: null,
          bins,
        },
      });
      await sendTransaction(svm, instructions, user);
    });

    it("quoteCreateLimitOrder counts the bin arrays placeLimitOrder creates for a relative bin", async () => {
      const { user, dlmm } = await createPair();
      advanceTimeBy(svm, 2);
      await sendTransaction(
        svm,
        await dlmm.initializeBinArrays([0n], user),
        user,
      );
      await dlmm.refetchStates();

      const bins = [{ id: 0, amount: 1_000_000n }];
      const relativeBin = { activeId: 70, maxActiveBinSlippage: 70 };
      const quote = await dlmm.quoteCreateLimitOrder({ bins, relativeBin });
      const { instructions } = await dlmm.placeLimitOrder({
        owner: user.address,
        sender: user,
        payer: user,
        limitOrder: await generateKeyPairSigner(),
        params: { isAskSide: true, relativeBin, bins },
      });
      const created = instructions.filter((ix) =>
        INITIALIZE_BIN_ARRAY_DISCRIMINATOR.every((b, i) => ix.data?.[i] === b),
      );
      expect(quote.binArraysCount).toBe(created.length);
    });

    it("placeLimitOrder with relativeBin covers every bin array the active bin can move to", async () => {
      const { user, dlmm } = await createPair();
      await sendTransaction(
        svm,
        await dlmm.initializeBinArrays([1n], user),
        user,
      );
      advanceTimeBy(svm, 2);
      await goToABin(dlmm, 69, user);
      await dlmm.refetchStates();

      const limitOrder = await generateKeyPairSigner();
      const { instructions } = await dlmm.placeLimitOrder({
        owner: user.address,
        sender: user,
        payer: user,
        limitOrder,
        params: {
          isAskSide: true,
          relativeBin: { activeId: 69, maxActiveBinSlippage: 3 },
          bins: [{ id: 0, amount: 1_000_000n }],
        },
      });
      await goToABin(dlmm, 70, user);
      await sendTransaction(svm, instructions, user);

      const orders = await dlmm.getLimitOrderByUserAndLbPair(user.address);
      expect(orders.length).toBe(1);
    });

    it("placeLimitOrder with relativeBin neither creates nor passes a missing window-only bin array", async () => {
      const { user, dlmm } = await createPair();
      advanceTimeBy(svm, 2);
      await goToABin(dlmm, 69, user);
      await dlmm.refetchStates();

      const limitOrder = await generateKeyPairSigner();
      const { instructions } = await dlmm.placeLimitOrder({
        owner: user.address,
        sender: user,
        payer: user,
        limitOrder,
        params: {
          isAskSide: true,
          relativeBin: { activeId: 69, maxActiveBinSlippage: 3 },
          bins: [{ id: 0, amount: 1_000_000n }],
        },
      });
      const [upperBinArray] = await deriveBinArray(
        dlmm.pubkey,
        1n,
        programAddress,
      );
      const addresses = instructions.flatMap((ix) =>
        (ix.accounts ?? []).map((account) => account.address),
      );
      expect(addresses).not.toContain(upperBinArray);

      await sendTransaction(svm, instructions, user);
      expect((await fetchEncodedAccount(rpc, upperBinArray)).exists).toBe(
        false,
      );
    });

    it("addLiquidityByStrategyChunkable neither creates nor passes missing window-only bin arrays", async () => {
      const { user, dlmm } = await createPair();
      const positionPubKey = await generateKeyPairSigner();
      const initTx = await dlmm.createEmptyPosition({
        positionPubKey,
        minBinId: 0,
        maxBinId: 10,
        user,
      });
      await sendTransaction(svm, initTx.instructions, user);
      const txs = await dlmm.addLiquidityByStrategyChunkable({
        positionPubKey: positionPubKey.address,
        totalXAmount: BigInt(10e9),
        totalYAmount: 0n,
        strategy: {
          minBinId: 0,
          maxBinId: 10,
          strategyType: StrategyType.Spot,
        },
        user,
        slippage: 5,
      });
      const windowOnly = await Promise.all(
        [-1n, 1n].map(
          async (index) =>
            (await deriveBinArray(dlmm.pubkey, index, programAddress))[0],
        ),
      );
      const addresses = txs.flatMap((tx) =>
        tx.instructions.flatMap((ix) =>
          (ix.accounts ?? []).map((account) => account.address),
        ),
      );
      for (const address of windowOnly) {
        expect(addresses).not.toContain(address);
      }

      for (const tx of txs) {
        await sendTransaction(svm, tx.instructions, user);
      }
      for (const address of windowOnly) {
        expect((await fetchEncodedAccount(rpc, address)).exists).toBe(false);
      }
    });

    it("addLiquidityByStrategyChunkable leaves out a missing bitmap extension that only the slippage reaches", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(
        user,
        await generateKeyPairSigner(),
        35800,
        9,
        1,
      );
      await sendTransaction(
        svm,
        await dlmm.initializeBinArrays([512n], user),
        user,
      );
      const positionPubKey = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey,
        minBinId: 35790,
        maxBinId: 35815,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);

      const txs = await dlmm.addLiquidityByStrategyChunkable({
        positionPubKey: positionPubKey.address,
        totalXAmount: 1_000_000n,
        totalYAmount: 1_000_000n,
        strategy: {
          minBinId: 35790,
          maxBinId: 35815,
          strategyType: StrategyType.Spot,
        },
        user,
        slippage: 0.5,
      });
      for (const { instructions } of txs) {
        await sendTransaction(svm, instructions, user);
      }
    });

    it("rebalancePosition leaves out a missing bitmap extension that only the slippage reaches", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(
        user,
        await generateKeyPairSigner(),
        35800,
        9,
        1,
      );
      await sendTransaction(
        svm,
        await dlmm.initializeBinArrays([512n], user),
        user,
      );
      const positionPubKey = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey,
        minBinId: 35790,
        maxBinId: 35815,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);

      const { positionData } = await dlmm.getPosition(positionPubKey.address);
      const response = await dlmm.simulateRebalancePosition(
        positionPubKey.address,
        positionData,
        true,
        true,
        [
          {
            minDeltaId: -10,
            maxDeltaId: -1,
            x0: 0n,
            y0: 1_000_000n,
            deltaX: 0n,
            deltaY: 0n,
            favorXInActiveBin: false,
          },
        ],
        [],
      );
      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(response, 50, user);
      await sendTransaction(
        svm,
        [...initBinArrayInstructions, ...rebalancePositionInstruction],
        user,
      );
    });

    it("reads a limit order cancelled after its processed cohort was replaced", async () => {
      const { user, dlmm } = await createPair();
      advanceTimeBy(svm, 2);
      const place = async (bins: { id: number; amount: bigint }[]) => {
        const limitOrder = await generateKeyPairSigner();
        const tx = await dlmm.placeLimitOrder({
          owner: user.address,
          sender: user,
          payer: user,
          limitOrder,
          params: { isAskSide: true, relativeBin: null, bins },
        });
        await sendTransaction(svm, tx.instructions, user);
        return limitOrder;
      };

      const first = await place([
        { id: 0, amount: 1_000_000_000n },
        { id: 1, amount: 1_000_000_000n },
      ]);
      await swap(svm, false, 100_000_000n, dlmm, user);
      await dlmm.refetchStates();
      await place([{ id: 0, amount: 500_000_000n }]);

      const cancel = await dlmm.cancelLimitOrder({
        limitOrderPubkey: first.address,
        owner: user,
        rentReceiver: user.address,
        binIds: [0],
      });
      await sendTransaction(svm, cancel.instructions, user);

      await expect(dlmm.getLimitOrder(first.address)).resolves.toBeDefined();
      const orders = await dlmm.getLimitOrderByUserAndLbPair(user.address);
      expect(orders.length).toBe(2);
    });

    it("exact out quote matches the protocol fee the program accrues", async () => {
      const { user, dlmm } = await createPair();
      await addXLiquidity(dlmm, user, -30, -1, BigInt(10e9));
      await addXLiquidity(dlmm, user, 0, 30);
      await dlmm.refetchStates();

      for (const swapForY of [true, false]) {
        const binArrays = await dlmm.getBinArrayForSwap(swapForY);
        const quote = dlmm.swapQuoteExactOut(
          123_456_789n,
          swapForY,
          0,
          binArrays,
        );
        const [inToken, outToken] = swapForY
          ? [dlmm.lbPair.tokenXMint, dlmm.lbPair.tokenYMint]
          : [dlmm.lbPair.tokenYMint, dlmm.lbPair.tokenXMint];
        const before = (await fetchLbPair(rpc, dlmm.pubkey)).data.protocolFee;
        const tx = await dlmm.swapExactOut({
          inToken,
          outToken,
          outAmount: 123_456_789n,
          maxInAmount: quote.maxInAmount,
          lbPair: dlmm.pubkey,
          user,
          binArraysPubkey: quote.binArraysPubkey,
        });
        await sendTransaction(svm, tx.instructions, user);
        const after = (await fetchLbPair(rpc, dlmm.pubkey)).data.protocolFee;
        expect(
          after.amountX + after.amountY - before.amountX - before.amountY,
        ).toBe(quote.protocolFee);
      }
    });

    it("exact out quote measures the price impact from the first bin that fills", async () => {
      const { user, dlmm } = await createPair();
      await addXLiquidity(dlmm, user, 20, 20);
      await dlmm.refetchStates();

      const quote = dlmm.swapQuoteExactOut(
        1_000_000n,
        false,
        0,
        await dlmm.getBinArrayForSwap(false),
      );
      expect(quote.priceImpact.toNumber()).toBe(0);
    });

    it("swapWithPriceImpact pays what swapQuote returns", async () => {
      const { user, dlmm } = await createPair();
      await addXLiquidity(dlmm, user, 0, 10);
      const inAmount = 1_000_000n;
      const quote = dlmm.swapQuote(
        inAmount,
        false,
        0,
        await dlmm.getBinArrayForSwap(false),
      );
      const { tokenXMint: outToken, tokenYMint: inToken } = dlmm.lbPair;
      const [userTokenX] = await findAssociatedTokenPda({
        mint: outToken,
        owner: user.address,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      });
      const before = getBalance(svm, userTokenX);
      const { instructions } = await dlmm.swapWithPriceImpact({
        inToken,
        outToken,
        inAmount,
        priceImpact: 200,
        lbPair: dlmm.pubkey,
        user,
        binArraysPubkey: quote.binArraysPubkey,
      });
      await sendTransaction(svm, instructions, user);
      expect(getBalance(svm, userTokenX) - before).toBe(quote.outAmount);
    });

    it("closePosition and closePositionIfEmpty close an empty position", async () => {
      const { user, dlmm } = await createPair();
      for (const method of ["closePosition", "closePositionIfEmpty"] as const) {
        const positionPubKey = await generateKeyPairSigner();
        const createTx = await dlmm.createEmptyPosition({
          positionPubKey,
          minBinId: 0,
          maxBinId: 5,
          user,
        });
        await sendTransaction(svm, createTx.instructions, user);
        const position = await dlmm.getPosition(positionPubKey.address);
        const closeTx = await dlmm[method]({ owner: user, position });
        await sendTransaction(svm, closeTx.instructions, user);
        expect(svm.getAccount(positionPubKey.address).exists).toBe(false);
      }
    });

    it("closePosition and closePositionIfEmpty let an operator close the position of its owner", async () => {
      const { user, dlmm } = await createPair();
      const operator = await createAndFundWallet(svm);

      for (const method of ["closePosition", "closePositionIfEmpty"] as const) {
        const positionPubKey = await generateKeyPairSigner();
        const tx = await dlmm.createEmptyPosition({
          positionPubKey,
          minBinId: 0,
          maxBinId: 5,
          user,
        });
        await sendTransaction(svm, tx.instructions, user);
        patchPosition(positionPubKey.address, { operator: operator.address });

        const { instructions } = await dlmm[method]({
          owner: operator,
          position: await dlmm.getPosition(positionPubKey.address),
        });
        await sendTransaction(svm, instructions, operator);
        expect(
          (await fetchEncodedAccount(rpc, positionPubKey.address)).exists,
        ).toBe(false);
      }
    });

    it("enablePositionPermissionlessClaimFee sets the claim fee permission", async () => {
      const { user, dlmm } = await createPair();
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: 0,
        maxBinId: 5,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);
      const { instructions } = await dlmm.enablePositionPermissionlessClaimFee({
        position: position.address,
        owner: user,
      });
      await sendTransaction(svm, instructions, user);
      const { data } = await fetchPositionV2(rpc, position.address);
      expect(data.permissionlessOperationBits).toBe(
        encodePositionPermissions([PositionPermission.ClaimFee]),
      );
    });

    it("setPairStatusPermissionless turns swaps off and on before activation", async () => {
      const user = await createAndFundWallet(svm);
      const mints = [
        await generateKeyPairSigner(),
        await generateKeyPairSigner(),
      ];
      for (const mint of mints) {
        await createMint(svm, user, 9, mint);
        await mintTo(svm, user, mint.address, user, user.address, 1_000n);
      }
      const [tokenX, tokenY] = mints.map((mint) => mint.address);
      const createTx = await DLMM.createCustomizablePermissionlessLbPair2(
        rpc,
        10,
        tokenX,
        tokenY,
        0,
        100,
        ActivationType.Timestamp,
        false,
        user,
        svm.getClock().unixTimestamp + 100n,
        true,
        undefined,
        undefined,
        { cluster: "localhost" },
      );
      await sendTransaction(svm, createTx.instructions, user);
      const [pairAddress] = await deriveCustomizablePermissionlessLbPair(
        tokenX,
        tokenY,
        programAddress,
      );
      const dlmm = await DLMM.create(rpc, pairAddress, {
        cluster: "localhost",
      });
      for (const enable of [false, true]) {
        const tx = await dlmm.setPairStatusPermissionless(enable, user);
        await sendTransaction(svm, tx.instructions, user);
        const { data } = await fetchLbPair(rpc, pairAddress);
        expect(data.status).toBe(enable ? 0 : 1);
      }
    });

    it("getBins reads a single cached upper bin array and binArraysToBeCreate returns missing addresses", async () => {
      const { user, dlmm } = await createPair();
      await addXLiquidity(dlmm, user, 0, 10);

      const [binArrayAddress] = await deriveBinArray(
        dlmm.pubkey,
        0n,
        programAddress,
      );
      const account = await fetchEncodedAccount(rpc, binArrayAddress);
      if (!account.exists) throw new Error("bin array missing");
      const binArray = decodeBinArray(account).data;

      const bins: BinLiquidity[] = await getBins(
        dlmm,
        dlmm.pubkey,
        0,
        10,
        9,
        9,
        undefined,
        binArray,
      );
      expect(bins.some((bin) => bin.xAmount !== 0n)).toBe(true);

      const missing = await binArraysToBeCreate(dlmm, -1n, 1n);
      const expected = await Promise.all(
        [-1n, 1n].map(
          async (index) =>
            (await deriveBinArray(dlmm.pubkey, index, programAddress))[0],
        ),
      );
      expect(missing).toEqual(expected);
    });
  });

  it("strategy amounts equal what the program deposits", async () => {
    const user = await createAndFundWallet(svm);
    const cases = [
      {
        activeId: 0,
        lo: -3,
        hi: -1,
        x: 0n,
        y: 1_000_000_007n,
        type: StrategyType.Spot,
      },
      {
        activeId: 0,
        lo: 0,
        hi: 4,
        x: 5_000_000_003n,
        y: 0n,
        type: StrategyType.Spot,
      },
      {
        activeId: 0,
        lo: -3,
        hi: 3,
        x: 7_000_000_001n,
        y: 7_000_000_003n,
        type: StrategyType.Spot,
        singleSidedX: true,
      },
      {
        activeId: 1234,
        lo: 1224,
        hi: 1244,
        x: 3_000_000_007n,
        y: 2_000_000_011n,
        type: StrategyType.Curve,
      },
      {
        activeId: -777,
        lo: -787,
        hi: -767,
        x: 3_000_000_007n,
        y: 2_000_000_011n,
        type: StrategyType.BidAsk,
        singleSidedX: true,
      },
    ];
    for (const c of cases) {
      const dlmm = await newPair(
        user,
        await generateKeyPairSigner(),
        c.activeId,
      );
      const preview = toAmountsBothSideByStrategy(
        dlmm.lbPair.activeId,
        dlmm.lbPair.binStep,
        c.lo,
        c.hi,
        c.x,
        c.y,
        0n,
        0n,
        c.type,
        dlmm.tokenX.mint,
        dlmm.tokenY.mint,
        dlmm.clock,
        c.singleSidedX,
      );
      const position = await generateKeyPairSigner();
      const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: position,
        totalXAmount: c.x,
        totalYAmount: c.y,
        strategy: {
          strategyType: c.type,
          minBinId: c.lo,
          maxBinId: c.hi,
          singleSidedX: c.singleSidedX,
        },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);

      const bins = await readBins(dlmm, c.lo, c.hi);
      for (let binId = c.lo; binId <= c.hi; binId++) {
        const expected = preview.find((bin) => bin.binId === binId);
        const bin = bins.get(binId)!;
        expect([binId, bin.amountX, bin.amountY]).toEqual([
          binId,
          expected?.amountX ?? 0n,
          expected?.amountY ?? 0n,
        ]);
      }
    }
  });

  it("a Curve deposit leaves no dust in the last ask bin", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner(), -1610);
    const position = await generateKeyPairSigner();
    const createTx = await dlmm.createEmptyPosition({
      positionPubKey: position,
      minBinId: -1630,
      maxBinId: -1590,
      user,
    });
    await sendTransaction(svm, createTx.instructions, user);
    const txs = await dlmm.addLiquidityByStrategyChunkable({
      positionPubKey: position.address,
      totalXAmount: 5_032_098_742n,
      totalYAmount: 1_006_419_738n,
      strategy: {
        minBinId: -1630,
        maxBinId: -1590,
        strategyType: StrategyType.Curve,
      },
      user,
      slippage: 0,
    });
    for (const { instructions } of txs) {
      await sendTransaction(svm, instructions, user);
    }
  });

  it("weight amounts equal what the program deposits, with and without a transfer fee", async () => {
    const user = await createAndFundWallet(svm);
    for (const feeBps of [0, 100]) {
      const mintX = await createToken2022Mint(
        svm,
        LOCAL_ADMIN_KEYPAIR,
        [
          {
            type: "TransferFeeConfig",
            transferFeeBasisPoints: feeBps,
            maximumFee: 10n ** 18n,
          },
        ],
        9,
      );
      const mintY = await createMint(svm, LOCAL_ADMIN_KEYPAIR, 9);
      await mintTo(
        svm,
        LOCAL_ADMIN_KEYPAIR,
        mintX,
        LOCAL_ADMIN_KEYPAIR,
        user.address,
        10n ** 12n,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
      await mintTo(
        svm,
        LOCAL_ADMIN_KEYPAIR,
        mintY,
        LOCAL_ADMIN_KEYPAIR,
        user.address,
        10n ** 12n,
      );
      const createTx = await DLMM.createCustomizablePermissionlessLbPair2(
        rpc,
        10,
        mintX,
        mintY,
        0,
        100,
        1,
        false,
        user,
        undefined,
        undefined,
        ConcreteFunctionType.LimitOrder,
        undefined,
        { cluster: "localhost" },
      );
      await sendTransaction(svm, createTx.instructions, user);
      const [pairAddress] = await deriveCustomizablePermissionlessLbPair(
        mintX,
        mintY,
        programAddress,
      );
      const dlmm = await DLMM.create(rpc, pairAddress, {
        cluster: "localhost",
      });

      const position = await generateKeyPairSigner();
      const createPositionTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: -3,
        maxBinId: 3,
        user,
      });
      await sendTransaction(svm, createPositionTx.instructions, user);

      const binIds = [-3, -2, -1, 0, 1, 2, 3];
      const distribution = calculateSpotDistribution(0, binIds);
      const totalX = 1_000_000_007n;
      const totalY = 1_000_000_009n;
      let sentX = 0n;
      let sentY = 0n;
      let totalValue = 0n;
      const values = distribution.map((bin) => {
        const x = (totalX * BigInt(bin.xAmountBpsOfTotal)) / 10_000n;
        const y = (totalY * BigInt(bin.yAmountBpsOfTotal)) / 10_000n;
        const valueOfX = (x * getQPriceFromId(bin.binId, 10)) >> 64n;
        sentX += x;
        sentY += y;
        totalValue += y + valueOfX;
        return { binId: bin.binId, value: y + valueOfX };
      });
      const weights = values.map(({ binId, value }) => ({
        binId,
        weight: Number((value * 65_535n) / totalValue),
      }));
      const preview = fromWeightDistributionToAmount(
        sentX,
        sentY,
        weights,
        10,
        0,
        0n,
        0n,
        dlmm.tokenX.mint,
        dlmm.tokenY.mint,
        dlmm.clock,
      );

      const txs = await dlmm.addLiquidityByWeight2({
        positionPubKey: position.address,
        totalXAmount: totalX,
        totalYAmount: totalY,
        xYAmountDistribution: distribution,
        user,
        slippage: 0,
      });
      for (const tx of txs) await sendTransaction(svm, tx.instructions, user);
      expect(distribution.length).toBe(binIds.length);

      const bins = await readBins(dlmm, -3, 3);
      for (const binId of binIds) {
        const expected = preview.find((bin) => bin.binId === binId);
        const bin = bins.get(binId)!;
        expect([feeBps, binId, bin.amountX, bin.amountY]).toEqual([
          feeBps,
          binId,
          expected!.amountX,
          expected!.amountY,
        ]);
      }
    }
  });

  it("spot distribution adds up to 10000 bps", () => {
    for (const [activeBin, binIds] of [
      [0, [-7, -6, -5, -4, -3, -2, -1]],
      [0, [1, 2, 3, 4, 5, 6, 7]],
      [0, [-3, -2, -1, 0, 1, 2, 3]],
    ] as const) {
      const distribution = calculateSpotDistribution(activeBin, [...binIds]);
      const total = (key: "xAmountBpsOfTotal" | "yAmountBpsOfTotal") =>
        distribution.reduce((sum, bin) => sum + bin[key], 0);
      expect(total("xAmountBpsOfTotal") + 0).toBe(
        binIds.some((id) => id > activeBin) ? 10_000 : 0,
      );
      expect(total("yAmountBpsOfTotal")).toBe(
        binIds.some((id) => id < activeBin) ? 10_000 : 0,
      );
    }
  });

  it("claims through a custom fee owner and lets a position operator remove liquidity", async () => {
    const owner = await createAndFundWallet(svm);
    const feeWallet = await createAndFundWallet(svm);
    const operatorWallet = await createAndFundWallet(svm);
    const trader = await createAndFundWallet(svm);
    const mint = await generateKeyPairSigner();
    const pairAddress = await createMintAndPair(mint, NATIVE_MINT, owner);
    const dlmm = await DLMM.create(rpc, pairAddress, { cluster: "localhost" });
    await mintTo(svm, owner, mint.address, owner, trader.address, 10n ** 11n);
    const [ownerTokenX] = await findAssociatedTokenPda({
      mint: dlmm.lbPair.tokenXMint,
      owner: owner.address,
      tokenProgram: dlmm.tokenX.owner,
    });

    const addPosition = async (patch: Partial<PositionV2>) => {
      const position = await generateKeyPairSigner();
      const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: position,
        totalXAmount: 5_000_000_000n,
        totalYAmount: 5_000_000_000n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: -5,
          maxBinId: 5,
        },
        user: owner,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, owner);
      patchPosition(position.address, patch);
      return position.address;
    };
    const withFeeOwner = await addPosition({ feeOwner: feeWallet.address });
    const withOperator = await addPosition({
      operator: operatorWallet.address,
    });

    await swap(svm, true, 1_000_000_000n, dlmm, trader);
    advanceTimeBy(svm, 5);
    await swap(svm, false, 1_000_000_000n, dlmm, trader);
    await dlmm.refetchStates();

    // the owner holds no wrapped SOL account, the fees go to the fee owner
    const claimTxs = await dlmm.claimSwapFee({
      owner,
      position: await dlmm.getPosition(withFeeOwner),
    });
    for (const tx of claimTxs)
      await sendTransaction(svm, tx.instructions, owner);
    const [feeOwnerTokenX] = await findAssociatedTokenPda({
      mint: dlmm.lbPair.tokenXMint,
      owner: feeWallet.address,
      tokenProgram: dlmm.tokenX.owner,
    });
    expect(getBalance(svm, feeOwnerTokenX) > 0n).toBe(true);

    const skipped = await dlmm.removeLiquidity({
      user: owner,
      position: withFeeOwner,
      fromBinId: -5,
      toBinId: 5,
      bps: 5_000,
      skipUnwrapSOL: true,
    });
    const closeAccount = skipped
      .flatMap((tx) => tx.instructions)
      .filter(
        (ix) =>
          ix.programAddress === TOKEN_PROGRAM_ADDRESS && ix.data?.[0] === 9,
      );
    expect(closeAccount.length).toBe(0);

    const balanceBefore = getBalance(svm, ownerTokenX);
    const operatorTxs = await dlmm.removeLiquidity({
      user: operatorWallet,
      position: withOperator,
      fromBinId: -5,
      toBinId: 5,
      bps: 10_000,
      shouldClaimAndClose: true,
    });
    for (const tx of operatorTxs) {
      await sendTransaction(svm, tx.instructions, operatorWallet);
    }
    expect(getBalance(svm, ownerTokenX) > balanceBefore).toBe(true);
    expect(svm.getAccount(withOperator).exists).toBe(false);
  });

  it("a position operator claims swap fees into the owner's token accounts", async () => {
    const owner = await createAndFundWallet(svm);
    const operatorWallet = await createAndFundWallet(svm);
    const trader = await createAndFundWallet(svm);
    const mint = await generateKeyPairSigner();
    const pairAddress = await createMintAndPair(mint, NATIVE_MINT, owner);
    const dlmm = await DLMM.create(rpc, pairAddress, { cluster: "localhost" });
    await mintTo(svm, owner, mint.address, owner, trader.address, 10n ** 11n);

    const position = await generateKeyPairSigner();
    const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: position,
      totalXAmount: 5_000_000_000n,
      totalYAmount: 5_000_000_000n,
      strategy: { strategyType: StrategyType.Spot, minBinId: -5, maxBinId: 5 },
      user: owner,
      slippage: 0,
    });
    await sendTransaction(svm, tx.instructions, owner);
    patchPosition(position.address, { operator: operatorWallet.address });

    await swap(svm, true, 1_000_000_000n, dlmm, trader);
    advanceTimeBy(svm, 5);
    await swap(svm, false, 1_000_000_000n, dlmm, trader);
    await dlmm.refetchStates();

    const atas = async (wallet: Address) =>
      Promise.all(
        [
          [dlmm.lbPair.tokenXMint, dlmm.tokenX.owner],
          [dlmm.lbPair.tokenYMint, dlmm.tokenY.owner],
        ].map(
          async ([mint, tokenProgram]) =>
            (
              await findAssociatedTokenPda({
                mint,
                owner: wallet,
                tokenProgram,
              })
            )[0],
        ),
      );
    const balances = async (wallet: Address) =>
      (await atas(wallet)).map((ata) => getBalance(svm, ata));
    const ownerBefore = await balances(owner.address);
    const operatorBefore = await balances(operatorWallet.address);

    const claimTxs = await dlmm.claimSwapFee({
      owner: operatorWallet,
      position: await dlmm.getPosition(position.address),
    });
    for (const claimTx of claimTxs)
      await sendTransaction(svm, claimTx.instructions, operatorWallet);

    const ownerAfter = await balances(owner.address);
    expect(ownerAfter[0] > ownerBefore[0]).toBe(true);
    expect(ownerAfter[1] > ownerBefore[1]).toBe(true);
    expect(await balances(operatorWallet.address)).toEqual(operatorBefore);
  });

  it("claimSwapFee skips the bins that only other positions fill", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, NATIVE_MINT);
    const position = await generateKeyPairSigner();
    const createTx = await dlmm.createExtendedEmptyPosition(
      -5,
      300,
      position,
      user,
    );
    await sendTransaction(svm, createTx.instructions, user);
    const deposit = { totalXAmount: 5_000_000_000n, user, slippage: 0 };
    const depositTx = await dlmm.addLiquidityByStrategy({
      ...deposit,
      positionPubKey: position.address,
      totalYAmount: 5_000_000_000n,
      strategy: { strategyType: StrategyType.Spot, minBinId: -5, maxBinId: 5 },
    });
    await sendTransaction(svm, depositTx.instructions, user);
    const otherTx = await dlmm.initializePositionAndAddLiquidityByStrategy({
      ...deposit,
      positionPubKey: await generateKeyPairSigner(),
      totalYAmount: 0n,
      strategy: {
        strategyType: StrategyType.Spot,
        minBinId: 150,
        maxBinId: 200,
      },
    });
    await sendTransaction(svm, otherTx.instructions, user);
    await swap(svm, true, 1_000_000_000n, dlmm, user);
    await dlmm.refetchStates();

    const claimTxs = await dlmm.claimSwapFee({
      owner: user,
      position: await dlmm.getPosition(position.address),
    });
    expect(claimTxs).toHaveLength(1);
    await sendTransaction(svm, claimTxs[0].instructions, user);
    const { positionData } = await dlmm.getPosition(position.address);
    expect([positionData.feeX, positionData.feeY]).toEqual([0n, 0n]);
  });

  it("getMaxPriceInBinArrays returns the price of the highest bin holding X", async () => {
    const user = await createAndFundWallet(svm);
    const add = async (
      dlmm: DLMM,
      minBinId: number,
      maxBinId: number,
      totalXAmount: bigint,
    ) => {
      const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: await generateKeyPairSigner(),
        totalXAmount,
        totalYAmount: 5_000_000_000n,
        strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);
    };

    const both = await newPair(user, await generateKeyPairSigner());
    await add(both, -5, 5, 5_000_000_000n);
    expect(await both.getMaxPriceInBinArrays(await both.getBinArrays())).toBe(
      both.fromPricePerLamport(getPriceOfBinByBinId(5, 10).toNumber()),
    );

    const onlyY = await newPair(user, await generateKeyPairSigner());
    await add(onlyY, -10, -1, 0n);
    expect(
      await onlyY.getMaxPriceInBinArrays(await onlyY.getBinArrays()),
    ).toBeNull();
  });

  it("increasePositionLength fills the position up to the maximum length", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const tx = await dlmm.createExtendedEmptyPosition(0, 999, position, user);
    await sendTransaction(svm, tx.instructions, user);

    const txs = await dlmm.increasePositionLength(
      position.address,
      ResizeSide.Upper,
      600,
      user,
      user,
    );
    for (const tx of txs) await sendTransaction(svm, tx.instructions, user);

    const account = await fetchEncodedAccount(rpc, position.address);
    if (!account.exists) throw new Error("position not found");
    expect(wrapPosition(position.address, account).width()).toBe(1400);
  });

  it("rent quotes equal the lamports the program charges", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const tx = await dlmm.createExtendedEmptyPosition(0, 999, position, user);
    await sendTransaction(svm, tx.instructions, user);

    const before = svm.getAccount(position.address);
    if (!before.exists) throw new Error("position not found");
    expect(before.data.length).toBe(calculatePositionSize(1000));

    const quote = await dlmm.quoteExtendPosition(0, 999, 100);
    const txs = await dlmm.increasePositionLength(
      position.address,
      ResizeSide.Upper,
      100,
      user,
      user,
    );
    for (const tx of txs) await sendTransaction(svm, tx.instructions, user);
    const after = svm.getAccount(position.address);
    if (!after.exists) throw new Error("position not found");
    expect(
      quote.positionExtendCost.mul(LAMPORTS_PER_SOL.toString()).toFixed(),
    ).toBe((after.lamports - before.lamports).toString());

    const withinLastBinArray = await dlmm.quoteExtendPosition(0, 999, 1);
    expect(
      quote.binArrayCost.sub(withinLastBinArray.binArrayCost).toNumber(),
    ).toBeCloseTo(
      Number(svm.minimumBalanceForRentExemption(10136n)) /
        Number(LAMPORTS_PER_SOL),
      8,
    );

    const baseRent = svm.minimumBalanceForRentExemption(0n);
    const perPosition =
      svm.minimumBalanceForRentExemption(1330n * 112n) - baseRent;
    const create = await dlmm.quoteCreatePosition({
      strategy: {
        minBinId: 0,
        maxBinId: 2799,
        strategyType: StrategyType.Spot,
      },
    });
    expect(create.positionCount).toBe(2);
    expect(create.positionReallocCost).toBeCloseTo(
      Number(2n * perPosition) / Number(LAMPORTS_PER_SOL),
      9,
    );
  });

  it("quotes count only the accounts a new position creates", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner(), 0, 9, 1);
    const quote = (minBinId: number, maxBinId: number) =>
      dlmm.quoteCreatePosition({
        strategy: { minBinId, maxBinId, strategyType: StrategyType.Spot },
      });

    for (const [minBinId, maxBinId] of [
      [0, 9],
      [35835, 35839],
    ]) {
      const { binArraysCount, bitmapExtensionCost } = await quote(
        minBinId,
        maxBinId,
      );
      expect(binArraysCount).toBe(1);
      expect(bitmapExtensionCost).toBe(0);
    }
    expect((await quote(35895, 35905)).bitmapExtensionCost).toBeGreaterThan(0);

    const [bitmap] = await deriveBinArrayBitmapExtension(
      dlmm.pubkey,
      programAddress,
    );
    await sendTransaction(
      svm,
      [
        getInitializeBinArrayBitmapExtensionInstruction(
          {
            binArrayBitmapExtension: bitmap,
            funder: user,
            lbPair: dlmm.pubkey,
          },
          { programAddress },
        ),
      ],
      user,
    );
    expect((await quote(35895, 35905)).bitmapExtensionCost).toBe(0);
  });

  it("rent quotes follow the rent of the cluster", async () => {
    await withClusterRent(async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner(), 0, 9, 1);
      const sol = (lamports: bigint) =>
        Number(lamports) / Number(LAMPORTS_PER_SOL);
      const charged = (account: Address) => {
        const state = svm.getAccount(account);
        if (!state.exists) throw new Error("account not found");
        return state.lamports;
      };

      const position = await generateKeyPairSigner();
      const quote = await dlmm.quoteCreatePosition({
        strategy: {
          minBinId: 35900,
          maxBinId: 35999,
          strategyType: StrategyType.Spot,
        },
      });
      const extend = await dlmm.quoteExtendPosition(35900, 35969, 30);
      const limitOrderQuote = await dlmm.quoteCreateLimitOrder({
        bins: [{ id: 35900 }],
      });
      const tx = await dlmm.createExtendedEmptyPosition(
        35900,
        35999,
        position,
        user,
      );
      const binArrayTx = await dlmm.initializeBinArrays([512n], user);
      const [bitmap] = await deriveBinArrayBitmapExtension(
        dlmm.pubkey,
        programAddress,
      );
      await sendTransaction(
        svm,
        [
          ...tx.instructions,
          ...binArrayTx,
          getInitializeBinArrayBitmapExtensionInstruction(
            {
              binArrayBitmapExtension: bitmap,
              funder: user,
              lbPair: dlmm.pubkey,
            },
            { programAddress },
          ),
        ],
        user,
      );
      const [binArray] = await deriveBinArray(
        dlmm.pubkey,
        512n,
        programAddress,
      );

      expect(quote.positionCost + quote.positionReallocCost).toBeCloseTo(
        sol(charged(position.address)),
        9,
      );
      for (const [cost, binArraysCount] of [
        [quote.binArrayCost, quote.binArraysCount],
        [limitOrderQuote.binArrayCost, limitOrderQuote.binArraysCount],
        [extend.binArrayCost.toNumber(), 3],
      ]) {
        expect(cost / binArraysCount).toBeCloseTo(sol(charged(binArray)), 9);
      }
      expect(quote.bitmapExtensionCost).toBe(sol(charged(bitmap)));
      expect(limitOrderQuote.bitmapExtensionCost).toBe(sol(charged(bitmap)));
    });
  });

  it("seed liquidity costs follow the rent of the cluster", async () => {
    await withClusterRent(async () => {
      const { user, dlmm, minPrice, maxPrice } = await newLaunchPair();
      const owner = (await generateKeyPairSigner()).address;
      const lockReleasePoint = svm.getClock().slot + 86_400n * 31n;
      const seed = await dlmm.seedLiquidity(
        owner,
        200_000_000_000n,
        0.6,
        minPrice,
        maxPrice,
        await generateKeyPairSigner(),
        user,
        owner,
        user,
        lockReleasePoint,
        true,
      );
      const { costBreakdown } = await dlmm.seedLiquiditySingleBin(
        user,
        await generateKeyPairSigner(),
        1_000_000n,
        minPrice,
        false,
        owner,
        owner,
        user,
        lockReleasePoint,
        true,
      );

      const rent = (size: bigint) => svm.minimumBalanceForRentExemption(size);
      expect(costBreakdown.totalBinArraysLamports).toBe(rent(10136n));
      expect(costBreakdown.totalPositionLamports).toBe(rent(8120n));
      expect(costBreakdown.tokenOwnerProveAssociatedTokenAccountLamports).toBe(
        rent(165n),
      );
      expect(seed.costBreakdown.totalBinArraysLamports).toBe(
        seed.costBreakdown.totalBinArraysCount * rent(10136n),
      );
      expect(seed.costBreakdown.totalPositionLamports).toBe(
        seed.costBreakdown.totalPositionCount * rent(8120n),
      );
    });
  });

  /** A customizable pool before activation, where an operator can seed. */
  async function newLaunchPair() {
    const user = await createAndFundWallet(svm);
    const mintX = await createMint(svm, LOCAL_ADMIN_KEYPAIR, 5);
    const mintY = await createMint(svm, LOCAL_ADMIN_KEYPAIR, 6);
    for (const mint of [mintX, mintY]) {
      await mintTo(
        svm,
        LOCAL_ADMIN_KEYPAIR,
        mint,
        LOCAL_ADMIN_KEYPAIR,
        user.address,
        10n ** 12n,
      );
    }
    const binStep = 100;
    const minPrice = 0.000001;
    const maxPrice = 0.00003;
    const minBinId = DLMM.getBinIdFromPrice(
      new Decimal(minPrice * 10),
      binStep,
      false,
    );
    const createTx = await DLMM.createCustomizablePermissionlessLbPair(
      rpc,
      binStep,
      mintX,
      mintY,
      minBinId,
      500,
      ActivationType.Slot,
      false,
      user,
      svm.getClock().slot + 100n,
      false,
      undefined,
      undefined,
      { cluster: "localhost" },
    );
    await sendTransaction(svm, createTx.instructions, user);
    const [pairAddress] = await deriveCustomizablePermissionlessLbPair(
      mintX,
      mintY,
      programAddress,
    );
    const dlmm = await DLMM.create(rpc, pairAddress, { cluster: "localhost" });
    return { user, dlmm, minPrice, maxPrice };
  }

  it("seedLiquidity initializes each bin array once", async () => {
    const { user, dlmm, minPrice, maxPrice } = await newLaunchPair();

    const seed = await dlmm.seedLiquidity(
      (await generateKeyPairSigner()).address,
      200_000_000_000n,
      0.6,
      minPrice,
      maxPrice,
      await generateKeyPairSigner(),
      user,
      (await generateKeyPairSigner()).address,
      user,
      svm.getClock().slot + 86_400n * 31n,
      true,
    );
    const initialized = seed.initializeBinArraysAndPositionIxs
      .flat()
      .filter(
        (ix) =>
          ix.data &&
          INITIALIZE_BIN_ARRAY_DISCRIMINATOR.every(
            (byte, i) => ix.data?.[i] === byte,
          ),
      )
      .map((ix) => ix.accounts![1].address);
    expect(new Set(initialized).size).toBe(initialized.length);
    expect(seed.costBreakdown.totalBinArraysCount).toBe(
      BigInt(initialized.length),
    );
  });

  it.each([1_000_000n, 900_000_000_003n])(
    "seedLiquidity deposits %s along the curve for an operator without a quote token account",
    async (seedAmount) => {
      const user = await createAndFundWallet(svm);
      const operator = await generateKeyPairSigner();
      const mintX = await createMint(svm, LOCAL_ADMIN_KEYPAIR, 6);
      for (const holder of [user, operator]) {
        await getOrCreateAssociatedTokenAccount(
          svm,
          user,
          mintX,
          holder.address,
        );
        await mintTo(
          svm,
          LOCAL_ADMIN_KEYPAIR,
          mintX,
          LOCAL_ADMIN_KEYPAIR,
          holder.address,
          10n ** 12n,
        );
      }
      const createTx = await DLMM.createCustomizablePermissionlessLbPair(
        rpc,
        100,
        mintX,
        NATIVE_MINT,
        DLMM.getBinIdFromPrice(new Decimal(100), 100, false),
        500,
        ActivationType.Slot,
        false,
        user,
        svm.getClock().slot + 100n,
        false,
        undefined,
        undefined,
        { cluster: "localhost" },
      );
      await sendTransaction(svm, createTx.instructions, user);
      const [pairAddress] = await deriveCustomizablePermissionlessLbPair(
        mintX,
        NATIVE_MINT,
        programAddress,
      );
      const dlmm = await DLMM.create(rpc, pairAddress, {
        cluster: "localhost",
      });

      const owner = (await generateKeyPairSigner()).address;
      const seed = await dlmm.seedLiquidity(
        owner,
        seedAmount,
        0.6,
        0.12,
        0.3,
        await generateKeyPairSigner(),
        user,
        owner,
        operator,
        0n,
        true,
      );
      for (const instructions of [
        seed.sendPositionOwnerTokenProveIxs,
        ...seed.initializeBinArraysAndPositionIxs,
        ...seed.addLiquidityIxs,
      ]) {
        await sendTransaction(svm, instructions, user);
      }
      // A last deposit that also creates the account does not fit in a legacy transaction
      expect(
        seed.addLiquidityIxs
          .flat()
          .every((ix) => ix.programAddress === programAddress),
      ).toBe(true);

      const { userPositions } = await dlmm.getPositionsByUserAndLbPair(owner);
      const deposits = userPositions
        .flatMap(({ positionData }) => positionData.positionBinData)
        .map((bin) => [bin.binId, BigInt(bin.positionXAmount)] as const)
        .filter(([, amount]) => amount > 0n);
      const curve = generateAmountForBinRange(
        seedAmount,
        100,
        6,
        9,
        Math.min(...deposits.map(([binId]) => binId)),
        Math.max(...deposits.map(([binId]) => binId)) + 1,
        1 / 0.6,
      );
      expect(deposits.length).toBe(curve.size);
      for (const [binId, amount] of deposits) {
        const difference = Number(amount - curve.get(binId)!);
        expect(Math.abs(difference)).toBeLessThan(1_000);
      }
    },
  );

  it("addLiquidityByWeight2 leaves the distribution it is given untouched", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const createPositionTx = await dlmm.createEmptyPosition({
      positionPubKey: position,
      minBinId: -3,
      maxBinId: 3,
      user,
    });
    await sendTransaction(svm, createPositionTx.instructions, user);
    const distribution = calculateSpotDistribution(0, [-3, -2, -1, 0, 1, 2, 3]);
    await dlmm.addLiquidityByWeight2({
      positionPubKey: position.address,
      totalXAmount: 1_000_000_000n,
      totalYAmount: 1_000_000_000n,
      xYAmountDistribution: distribution,
      user,
      slippage: 0,
    });
    expect(distribution.length).toBe(7);
  });

  it("getLbPairLockInfo reads pairs without rewards", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: position,
      totalXAmount: 1_000_000_000n,
      totalYAmount: 1_000_000_000n,
      strategy: { strategyType: StrategyType.Spot, minBinId: -3, maxBinId: 3 },
      user,
      slippage: 0,
    });
    await sendTransaction(svm, tx.instructions, user);
    patchPosition(position.address, { lockReleasePoint: 10n ** 12n });

    const [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
      dlmm.pubkey,
      programAddress,
    );
    await sendTransaction(
      svm,
      [
        getInitializeBinArrayBitmapExtensionInstruction(
          { binArrayBitmapExtension, funder: user, lbPair: dlmm.pubkey },
          { programAddress },
        ),
      ],
      user,
    );
    const { positions } = await dlmm.getLbPairLockInfo();
    expect(positions.map((p) => p.positionAddress)).toEqual([position.address]);
    expect(BigInt(positions[0].tokenXAmount) > 0n).toBe(true);
  });

  it("getTokenDecimals reads a mint and rejects an account that is not a mint", async () => {
    const user = await createAndFundWallet(svm);
    const splMint = await createMint(svm, LOCAL_ADMIN_KEYPAIR, 6);
    const token2022Mint = await createToken2022Mint(
      svm,
      LOCAL_ADMIN_KEYPAIR,
      [
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: 100,
          maximumFee: 10n ** 18n,
        },
      ],
      9,
    );
    expect(await getTokenDecimals(rpc, splMint)).toBe(6);
    expect(await getTokenDecimals(rpc, token2022Mint)).toBe(9);

    for (const [mint, tokenProgram] of [
      [splMint, TOKEN_PROGRAM_ADDRESS],
      [token2022Mint, TOKEN_2022_PROGRAM_ADDRESS],
    ]) {
      const tokenAccount = await getOrCreateAssociatedTokenAccount(
        svm,
        user,
        mint,
        user.address,
        tokenProgram,
      );
      await expect(getTokenDecimals(rpc, tokenAccount)).rejects.toThrow(
        "is not a token mint",
      );
    }
    const splMintAccount = svm.getAccount(splMint);
    assertAccountExists(splMintAccount);
    const foreignMint = (await generateKeyPairSigner()).address;
    svm.setAccount({
      ...splMintAccount,
      address: foreignMint,
      programAddress: LBCLMM_PROGRAM_IDS["localhost"],
    });
    await expect(getTokenDecimals(rpc, foreignMint)).rejects.toThrow(
      "is not a token mint",
    );
  });

  it("createLbPair looks for an existing pair in the program of its options", async () => {
    const user = await generateKeyPairSigner();
    svm.airdrop(user.address, lamports(5_000_000_000n));
    const customProgram = (await generateKeyPairSigner()).address;

    const dlmm = await newPair(user, NATIVE_MINT);
    const [pairKey] = await deriveLbPair2(
      dlmm.tokenX.publicKey,
      dlmm.tokenY.publicKey,
      10,
      7777,
      customProgram,
    );
    const pairAccount = svm.getAccount(dlmm.pubkey);
    assertAccountExists(pairAccount);
    const { parameters } = dlmm.lbPair;
    svm.setAccount({
      ...pairAccount,
      address: pairKey,
      programAddress: customProgram,
      data: new Uint8Array(
        getLbPairEncoder().encode({
          ...dlmm.lbPair,
          parameters: { ...parameters, baseFeePowerFactor: 0 },
        }),
      ),
    });

    await expect(
      DLMM.createLbPair(
        rpc,
        user,
        dlmm.tokenX.publicKey,
        dlmm.tokenY.publicKey,
        10,
        7777,
        customProgram,
        0,
        { programAddress: customProgram },
      ),
    ).rejects.toThrow("Pool already exists");
  });

  for (const { difference, functionType, existingType, collectFeeMode } of [
    {
      difference: "collect fee mode",
      functionType: FunctionType.LimitOrder,
      existingType: ConcreteFunctionType.LimitOrder,
      collectFeeMode: CollectFeeMode.OnlyY,
    },
    {
      difference: "function type",
      functionType: FunctionType.LiquidityMining,
      existingType: ConcreteFunctionType.LiquidityMining,
      collectFeeMode: CollectFeeMode.InputOnly,
    },
    {
      difference: "address",
      functionType: FunctionType.LimitOrder,
      existingType: ConcreteFunctionType.LimitOrder,
      collectFeeMode: CollectFeeMode.InputOnly,
    },
  ]) {
    it(`createLbPair2 creates a pair whose ${difference} differs from an existing pair`, async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const [tokenX, tokenY] = [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey];
      const { parameters } = dlmm.lbPair;

      const [existingPair] = await deriveLbPair2(
        tokenX,
        tokenY,
        10,
        parameters.baseFactor,
        programAddress,
      );
      const [legacyPair] = await deriveLbPair(
        tokenX,
        tokenY,
        10,
        programAddress,
      );
      const pairAccount = svm.getAccount(dlmm.pubkey);
      assertAccountExists(pairAccount);
      const data = new Uint8Array(
        getLbPairEncoder().encode({
          ...dlmm.lbPair,
          parameters: { ...parameters, functionType },
        }),
      );
      for (const address of [existingPair, legacyPair]) {
        svm.setAccount({ ...pairAccount, address, data });
      }

      const [presetParameter] = await derivePresetParameterWithIndex(
        40_000,
        programAddress,
      );
      svm.setAccount({
        ...pairAccount,
        address: presetParameter,
        data: new Uint8Array(
          getPresetParameter2Encoder().encode({
            ...parameters,
            binStep: 10,
            index: 40_000,
            concreteFunctionType: ConcreteFunctionType.LimitOrder,
            collectFeeMode,
            padding0: new Uint8Array(7),
            padding1: new Array(19).fill(0n),
          }),
        ),
      });

      const createPair = () =>
        DLMM.createLbPair2(rpc, user, tokenX, tokenY, presetParameter, 0, {
          cluster: "localhost",
        });
      const { instructions } = await createPair();
      await sendTransaction(svm, instructions, user);
      await expect(createPair()).rejects.toThrow("Pool already exists");

      const findPair = (type: ConcreteFunctionType, feeMode: CollectFeeMode) =>
        DLMM.getPairPubkeyIfExists(
          rpc,
          tokenX,
          tokenY,
          10,
          parameters.baseFactor,
          parameters.baseFeePowerFactor,
          type,
          feeMode,
          { cluster: "localhost" },
        );
      const [createdPair] = await deriveLbPairWithPresetParamWithIndexKey(
        presetParameter,
        tokenX,
        tokenY,
        programAddress,
      );
      expect(await findPair(existingType, CollectFeeMode.InputOnly)).toBe(
        existingPair,
      );
      expect(
        await findPair(ConcreteFunctionType.LimitOrder, collectFeeMode),
      ).toBe(difference === "address" ? existingPair : createdPair);
    });
  }

  it("simulated rebalance keeps one price unit when the token decimals differ", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner(), 0, 6);
    const position = await generateKeyPairSigner();
    const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: position,
      totalXAmount: 1_000_000n,
      totalYAmount: 1_000_000n,
      strategy: { strategyType: StrategyType.Spot, minBinId: -3, maxBinId: 3 },
      user,
      slippage: 0,
    });
    await sendTransaction(svm, tx.instructions, user);

    const { positionData } = await dlmm.getPosition(position.address);
    const { rebalancePosition } = await dlmm.simulateRebalancePosition(
      position.address,
      positionData,
      false,
      false,
      [
        {
          minDeltaId: 1,
          maxDeltaId: 5,
          x0: 100_000n,
          y0: 0n,
          deltaX: 0n,
          deltaY: 0n,
          favorXInActiveBin: false,
        },
      ],
      [],
    );
    for (const bin of rebalancePosition.rebalancePositionBinData) {
      const price = getPriceOfBinByBinId(bin.binId, 10);
      expect(Number(bin.price)).toBeCloseTo(price.toNumber(), 9);
      expect(Number(bin.pricePerToken)).toBeCloseTo(
        price.toNumber() / 1_000,
        9,
      );
    }
  });

  describe("deposits past the default bitmap", () => {
    const activeId = 35_835;
    const minBinId = 35_836;
    const maxBinId = 35_845;
    const binIds = Array.from({ length: 10 }, (_, i) => minBinId + i);
    const distribution = binIds.map((binId) => ({
      binId,
      xAmountBpsOfTotal: 1_000,
      yAmountBpsOfTotal: 0,
    }));

    async function createPair() {
      const user = await createAndFundWallet(svm);
      const mintY = await generateKeyPairSigner();
      const dlmm = await newPair(user, mintY, activeId, 9, 1);
      return { user, dlmm, position: await generateKeyPairSigner() };
    }

    it("initializePositionAndAddLiquidityByWeight creates the bitmap extension", async () => {
      const { user, dlmm, position } = await createPair();
      const tx = await dlmm.initializePositionAndAddLiquidityByWeight({
        positionPubKey: position,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        xYAmountDistribution: distribution,
        user,
        slippage: 0,
      });
      for (const { instructions } of [tx].flat()) {
        await sendTransaction(svm, instructions, user);
      }
      const { positionData } = await dlmm.getPosition(position.address);
      expect(BigInt(positionData.totalXAmount) > 990_000_000n).toBe(true);
    });

    it("addLiquidityByWeight creates the bitmap extension", async () => {
      const { user, dlmm, position } = await createPair();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId,
        maxBinId,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);
      const tx = await dlmm.addLiquidityByWeight({
        positionPubKey: position.address,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        xYAmountDistribution: distribution,
        user,
        slippage: 0,
      });
      for (const { instructions } of [tx].flat()) {
        await sendTransaction(svm, instructions, user);
      }
      const { positionData } = await dlmm.getPosition(position.address);
      expect(BigInt(positionData.totalXAmount) > 990_000_000n).toBe(true);
    });

    it("removeLiquidity withdraws a deposit that created the bitmap extension", async () => {
      const { user, dlmm, position } = await createPair();
      const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: position,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);
      advanceTimeBy(svm, 1);

      const [removeTx] = await dlmm.removeLiquidity({
        user,
        position: position.address,
        fromBinId: minBinId,
        toBinId: maxBinId,
        bps: 10_000,
        shouldClaimAndClose: true,
      });
      await sendTransaction(svm, removeTx.instructions, user);
      expect(svm.getAccount(position.address).exists).toBe(false);
    });
  });

  describe("an account that is not initialized", () => {
    const createSystemAccount = ([account]: readonly [Address, ...unknown[]]) =>
      svm.airdrop(account, lamports(1_000_000n));

    it("is not read as a bitmap extension", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      createSystemAccount(
        await deriveBinArrayBitmapExtension(dlmm.pubkey, programAddress),
      );

      const opt = { cluster: "localhost" } as const;
      const pair = await DLMM.create(rpc, dlmm.pubkey, opt);
      const [pairOfList] = await DLMM.createMultiple(rpc, [dlmm.pubkey], opt);
      await dlmm.refetchStates();
      for (const { binArrayBitmapExtension } of [pair, pairOfList, dlmm]) {
        expect(binArrayBitmapExtension ?? null).toBeNull();
      }
    });

    it("is not read as a bin array", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: 71,
        maxBinId: 73,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);
      for (const index of [-1n, 0n]) {
        createSystemAccount(
          await deriveBinArray(dlmm.pubkey, index, programAddress),
        );
      }

      const { positionData } = await dlmm.getPosition(position.address);
      await dlmm.simulateRebalancePosition(
        position.address,
        positionData,
        false,
        false,
        [
          {
            minDeltaId: 71,
            maxDeltaId: 73,
            x0: 1_000_000n,
            y0: 0n,
            deltaX: 0n,
            deltaY: 0n,
            favorXInActiveBin: false,
          },
        ],
        [],
      );

      const initIxs = await dlmm.initializeBinArrays([-1n], user);
      expect(initIxs.length).toBe(1);
      await sendTransaction(svm, initIxs, user);
      const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: await generateKeyPairSigner(),
        totalXAmount: 1_000_000_000n,
        totalYAmount: 1_000_000_000n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: -3,
          maxBinId: 3,
        },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);
    });

    it("is not read as a token badge or a pair", async () => {
      const user = await createAndFundWallet(svm);
      const [mintX, mintY] = [
        await generateKeyPairSigner(),
        await generateKeyPairSigner(),
      ];
      createSystemAccount(
        await deriveTokenBadge(mintX.address, programAddress),
      );
      await createMintAndPair(mintX, mintY, user);

      const [tokenX, tokenY] = [mintX.address, mintY.address];
      createSystemAccount(
        await deriveLbPair2(tokenX, tokenY, 10, 10_000, programAddress),
      );
      createSystemAccount(
        await deriveLbPair(tokenX, tokenY, 10, programAddress),
      );
      const existingPair = await DLMM.getPairPubkeyIfExists(
        rpc,
        tokenX,
        tokenY,
        10,
        10_000,
        0,
        undefined,
        undefined,
        { cluster: "localhost" },
      );
      expect(existingPair).toBeNull();
    });
  });

  it("a transfer hook without a list of extra accounts needs only its program", async () => {
    const user = await createAndFundWallet(svm);
    const hookProgram = TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS;
    const mint = await createToken2022Mint(svm, user, [
      { type: "TransferHook", programAddress: hookProgram },
    ]);
    const mintAccount = await fetchEncodedAccount(rpc, mint);
    assertAccountExists(mintAccount);

    const metas = [{ address: hookProgram, role: AccountRole.READONLY }];
    expect(
      await getExtraAccountMetasForTransferHook(rpc, mint, mintAccount),
    ).toEqual(metas);

    svm.airdrop(await deriveExtraAccountMetaList(mint), lamports(1_000_000n));
    expect(
      await getExtraAccountMetasForTransferHook(rpc, mint, mintAccount),
    ).toEqual(metas);
  });

  it("two swaps for SOL fit in one transaction of a wallet with wrapped SOL", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, NATIVE_MINT);
    const initTx = await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: await generateKeyPairSigner(),
      totalXAmount: 0n,
      totalYAmount: 1_000_000_000n,
      strategy: { strategyType: StrategyType.Spot, minBinId: -5, maxBinId: 0 },
      user,
      slippage: 0,
    });
    await sendTransaction(svm, initTx.instructions, user);
    await getOrCreateAssociatedTokenAccount(
      svm,
      user,
      NATIVE_MINT,
      user.address,
    );

    const binArrays = await dlmm.getBinArrayForSwap(true);
    const swapToSol = () =>
      dlmm.swap({
        inToken: dlmm.lbPair.tokenXMint,
        outToken: NATIVE_MINT,
        inAmount: 1_000_000n,
        minOutAmount: 0n,
        lbPair: dlmm.pubkey,
        user,
        binArraysPubkey: binArrays.map(({ publicKey }) => publicKey),
      });
    const [first, second] = [await swapToSol(), await swapToSol()];
    await sendTransaction(
      svm,
      [...first.instructions, ...second.instructions],
      user,
    );
  });

  it("createMultiple returns one instance per address when a pair is listed twice", async () => {
    const user = await createAndFundWallet(svm);
    const first = await newPair(user, await generateKeyPairSigner());
    const second = await newPair(user, await generateKeyPairSigner());
    const list = [first.pubkey, first.pubkey, second.pubkey];
    const pairs = await DLMM.createMultiple(rpc, list, {
      cluster: "localhost",
    });
    expect(pairs.map((pair) => pair.pubkey)).toEqual(list);
    for (const pair of pairs) {
      expect(pair.tokenX.mint.address).toBe(pair.lbPair.tokenXMint);
      expect(pair.tokenY.mint.address).toBe(pair.lbPair.tokenYMint);
    }
  });

  describe("payer different from the owner", () => {
    async function fundOwner(dlmm: DLMM, user: KeyPairSigner) {
      const owner = await generateKeyPairSigner();
      await getOrCreateAssociatedTokenAccount(
        svm,
        user,
        dlmm.tokenX.publicKey,
        owner.address,
      );
      await mintTo(
        svm,
        user,
        dlmm.tokenX.publicKey,
        user,
        owner.address,
        1_000_000_000n,
      );
      return owner;
    }

    it("initializeMultiplePositionAndAddLiquidityByStrategy charges the payer only", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const owner = await fundOwner(dlmm, user);

      const { instructionsByPositions } =
        await dlmm.initializeMultiplePositionAndAddLiquidityByStrategy(
          (count) =>
            Promise.all(
              Array.from({ length: count }, () => generateKeyPairSigner()),
            ),
          1_000_000_000n,
          0n,
          { strategyType: StrategyType.Spot, minBinId: 1, maxBinId: 10 },
          owner,
          user,
          0,
        );
      for (const position of instructionsByPositions) {
        await sendTransaction(
          svm,
          [position.initializePositionIx, ...position.initializeAtaIxs],
          user,
        );
        for (const instructions of position.addLiquidityIxs) {
          await sendTransaction(svm, instructions, user);
        }
      }
      const { userPositions } = await dlmm.getPositionsByUserAndLbPair(
        owner.address,
      );
      expect(userPositions.length).toBe(1);
    });

    it("rebalancePosition charges the rent payer only", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const owner = await fundOwner(dlmm, user);
      const { instructionsByPositions } =
        await dlmm.initializeMultiplePositionAndAddLiquidityByStrategy2(
          (count) =>
            Promise.all(
              Array.from({ length: count }, () => generateKeyPairSigner()),
            ),
          500_000_000n,
          0n,
          { strategyType: StrategyType.Spot, minBinId: 1, maxBinId: 10 },
          owner,
          user,
          0,
        );
      const { positionKeypair, transactionInstructions } =
        instructionsByPositions[0];
      for (const instructions of transactionInstructions) {
        await sendTransaction(svm, instructions, user);
      }

      const { positionData } = await dlmm.getPosition(positionKeypair.address);
      const response = await dlmm.simulateRebalancePosition(
        positionKeypair.address,
        positionData,
        true,
        true,
        [
          {
            minDeltaId: 71,
            maxDeltaId: 75,
            x0: 1_000_000n,
            y0: 0n,
            deltaX: 0n,
            deltaY: 0n,
            favorXInActiveBin: false,
          },
        ],
        [],
      );
      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(response, 0, owner, user);
      expect(initBinArrayInstructions.length).toBe(1);
      await sendTransaction(
        svm,
        [...initBinArrayInstructions, ...rebalancePositionInstruction],
        user,
      );
      expect(svm.getBalance(owner.address) ?? 0n).toBe(0n);
    });
  });

  it("a resize that changes nothing returns no transaction", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const tx = await dlmm.createEmptyPosition({
      positionPubKey: position,
      minBinId: 0,
      maxBinId: 0,
      user,
    });
    await sendTransaction(svm, tx.instructions, user);
    expect(
      await dlmm.decreasePositionLength(
        position.address,
        ResizeSide.Upper,
        1,
        user,
      ),
    ).toEqual([]);
    expect(
      await dlmm.increasePositionLength(
        position.address,
        ResizeSide.Upper,
        0,
        user,
        user,
      ),
    ).toEqual([]);
  });

  describe("deposits away from the current range of the position", () => {
    async function openPosition() {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const position = await generateKeyPairSigner();
      const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: position,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        strategy: { strategyType: StrategyType.Spot, minBinId: 1, maxBinId: 5 },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);
      return { user, dlmm, position: position.address };
    }

    for (const [side, minBinId, maxBinId] of [
      ["above", 141, 145],
      ["below", -75, -71],
    ] as const) {
      const isAbove = side === "above";

      it(`rebalancePosition fills the gap to a deposit ${side} the position`, async () => {
        const { user, dlmm, position } = await openPosition();
        const { positionData } = await dlmm.getPosition(position);
        const response = await dlmm.simulateRebalancePosition(
          position,
          positionData,
          true,
          true,
          [
            {
              minDeltaId: minBinId,
              maxDeltaId: maxBinId,
              x0: isAbove ? 1_000_000n : 0n,
              y0: isAbove ? 0n : 1_000_000n,
              deltaX: 0n,
              deltaY: 0n,
              favorXInActiveBin: false,
            },
          ],
          [],
        );
        const { initBinArrayInstructions, rebalancePositionInstruction } =
          await dlmm.rebalancePosition(response, 0, user);
        expect(response.binArrayCount).toBe(initBinArrayInstructions.length);
        await sendTransaction(
          svm,
          [...initBinArrayInstructions, ...rebalancePositionInstruction],
          user,
        );

        const { data } = await fetchPositionV2(rpc, position);
        expect(data.lowerBinId).toBe(Math.min(1, minBinId));
        expect(data.upperBinId).toBe(Math.max(5, maxBinId));
      });

      it(`addLiquidityByStrategyChunkable fills the gap to a deposit ${side} the position`, async () => {
        const { user, dlmm, position } = await openPosition();
        const [tx] = await dlmm.addLiquidityByStrategyChunkable({
          positionPubKey: position,
          totalXAmount: isAbove ? 1_000_000_000n : 0n,
          totalYAmount: isAbove ? 0n : 1_000_000_000n,
          strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
          user,
          slippage: 0,
        });
        await sendTransaction(svm, tx.instructions, user);

        const { data } = await fetchPositionV2(rpc, position);
        expect(data.lowerBinId).toBe(Math.min(1, minBinId));
        expect(data.upperBinId).toBe(Math.max(5, maxBinId));
      });
    }

    for (const [side, minBinId, maxBinId] of [
      ["above", 5, 500],
      ["far above", 300, 500],
      ["below", -500, 0],
      ["far below", -500, -300],
      ["on both sides of", -250, 250],
    ] as const) {
      it(`addLiquidityByStrategyChunkable deposits ${side} the position in the returned order`, async () => {
        const { user, dlmm, position } = await openPosition();
        const txs = await dlmm.addLiquidityByStrategyChunkable({
          positionPubKey: position,
          totalXAmount: maxBinId > 0 ? 10_000_000_000n : 0n,
          totalYAmount: minBinId < 0 ? 10_000_000_000n : 0n,
          strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
          user,
          slippage: 0,
        });
        for (const { instructions } of txs) {
          await sendTransaction(svm, instructions, user);
        }

        const { data } = await fetchPositionV2(rpc, position);
        expect(data.lowerBinId).toBe(Math.min(1, minBinId));
        expect(data.upperBinId).toBe(Math.max(5, maxBinId));
      });
    }

    it("addLiquidityByStrategyChunkable still fits when the active bin moves inside the slippage", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner(), 0, 9, 1);
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: position,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: 0,
          maxBinId: 69,
        },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, createTx.instructions, user);
      await sendTransaction(
        svm,
        await dlmm.initializeBinArrays([-1n, 1n, 2n], user),
        user,
      );

      const txs = await dlmm.addLiquidityByStrategyChunkable({
        positionPubKey: position.address,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: 70,
          maxBinId: 139,
        },
        user,
        slippage: 0.5,
      });
      const pair = svm.getAccount(dlmm.pubkey);
      assertAccountExists(pair);
      svm.setAccount({
        ...pair,
        data: new Uint8Array(
          getLbPairEncoder().encode({
            ...getLbPairDecoder().decode(pair.data),
            activeId: 31,
          }),
        ),
      });
      for (const { instructions } of txs) {
        await sendTransaction(svm, instructions, user);
      }

      const { data } = await fetchPositionV2(rpc, position.address);
      expect(data.upperBinId).toBe(170);
    });

    for (const [side, minBinId, maxBinId] of [
      ["above", 1306, 1315],
      ["below", -1309, -1300],
    ] as const) {
      it(`addLiquidityByStrategyChunkable fills a gap of 1300 bins ${side} the position within the compute limit`, async () => {
        const { user, dlmm, position } = await openPosition();
        const txs = await dlmm.addLiquidityByStrategyChunkable({
          positionPubKey: position,
          totalXAmount: side === "above" ? 1_000_000_000n : 0n,
          totalYAmount: side === "above" ? 0n : 1_000_000_000n,
          strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
          user,
          slippage: 0,
        });
        for (const { instructions } of txs) {
          const result = await sendTransaction(svm, instructions, user);
          expect(Number(result.computeUnitsConsumed())).toBeLessThan(1_200_000);
        }

        const { data } = await fetchPositionV2(rpc, position);
        expect(data.lowerBinId).toBe(Math.min(1, minBinId));
        expect(data.upperBinId).toBe(Math.max(5, maxBinId));
      });
    }

    it("rebalancePosition grows downward at the highest bin of the pair", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(
        user,
        await generateKeyPairSigner(),
        870,
        9,
        400,
      );
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: 860,
        maxBinId: 879,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);

      const { positionData } = await dlmm.getPosition(position.address);
      const response = await dlmm.simulateRebalancePosition(
        position.address,
        positionData,
        true,
        true,
        [
          {
            minDeltaId: -170,
            maxDeltaId: -1,
            x0: 0n,
            y0: 1_000_000n,
            deltaX: 0n,
            deltaY: 0n,
            favorXInActiveBin: false,
          },
        ],
        [],
      );
      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(response, 0, user);
      await sendTransaction(
        svm,
        [...initBinArrayInstructions, ...rebalancePositionInstruction],
        user,
      );

      const { data } = await fetchPositionV2(rpc, position.address);
      expect(data.lowerBinId).toBe(700);
      expect(data.upperBinId).toBe(869);
    });

    for (const [name, minDeltaId, maxDeltaId] of [
      ["grows", 100, 151],
      ["shrinks", 1, 5],
    ] as const) {
      it(`simulateRebalancePosition counts the lamports a position already holds when it ${name}`, async () => {
        const { user, dlmm, position } = await openWidePosition(1, 80, [
          [1, 5],
        ]);
        const account = svm.getAccount(position);
        assertAccountExists(account);
        svm.setAccount({
          ...account,
          lamports: lamports(account.lamports * 2n),
        });
        const before = svm.getBalance(position)!;

        const { positionData } = await dlmm.getPosition(position);
        const response = await dlmm.simulateRebalancePosition(
          position,
          positionData,
          true,
          true,
          [
            {
              minDeltaId,
              maxDeltaId,
              x0: 1_000_000n,
              y0: 0n,
              deltaX: 0n,
              deltaY: 0n,
              favorXInActiveBin: false,
            },
          ],
          [],
        );
        const { initBinArrayInstructions, rebalancePositionInstruction } =
          await dlmm.rebalancePosition(response, 0, user);
        await sendTransaction(
          svm,
          [...initBinArrayInstructions, ...rebalancePositionInstruction],
          user,
        );

        expect(response.simulationResult.rentalCostLamports).toBe(
          svm.getBalance(position)! - before,
        );
      });
    }

    it("rebalancePosition grows a position by more bins than one instruction can add", async () => {
      const { user, dlmm, position } = await openPosition();
      const { positionData } = await dlmm.getPosition(position);
      const response = await dlmm.simulateRebalancePosition(
        position,
        positionData,
        true,
        true,
        [
          {
            minDeltaId: 6,
            maxDeltaId: 200,
            x0: 1_000_000n,
            y0: 0n,
            deltaX: 0n,
            deltaY: 0n,
            favorXInActiveBin: false,
          },
        ],
        [],
      );
      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(response, 0, user);
      await sendTransaction(
        svm,
        [...initBinArrayInstructions, ...rebalancePositionInstruction],
        user,
      );

      const { data } = await fetchPositionV2(rpc, position);
      expect(data.lowerBinId).toBe(1);
      expect(data.upperBinId).toBe(200);
    });

    async function openWidePosition(
      minBinId: number,
      maxBinId: number,
      heldRanges: readonly (readonly [number, number])[],
    ) {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createExtendedEmptyPosition(
        minBinId,
        maxBinId,
        position,
        user,
      );
      await sendTransaction(svm, createTx.instructions, user);
      for (const [min, max] of heldRanges) {
        await deposit(user, dlmm, position.address, min, max);
      }
      return { user, dlmm, position: position.address };
    }

    async function deposit(
      user: KeyPairSigner,
      dlmm: DLMM,
      positionPubKey: Address,
      minBinId: number,
      maxBinId: number,
    ) {
      const txs = await dlmm.addLiquidityByStrategyChunkable({
        positionPubKey,
        totalXAmount: maxBinId > 0 ? 1_000_000_000n : 0n,
        totalYAmount: minBinId < 0 ? 1_000_000_000n : 0n,
        strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
        user,
        slippage: 0,
      });
      for (const { instructions } of txs) {
        await sendTransaction(svm, instructions, user);
      }
    }

    for (const [name, heldRanges, minBinId, maxBinId, lower, upper] of [
      [
        "above",
        [
          [31, 40],
          [1391, 1400],
        ],
        1402,
        1410,
        31,
        1410,
      ],
      ["far above", [[1001, 1010]], 1700, 1710, 1001, 1710],
      [
        "below",
        [
          [2, 10],
          [1361, 1370],
        ],
        -10,
        -2,
        -10,
        1389,
      ],
      ["far below", [[401, 410]], -300, -290, -300, 1099],
      ["partly below", [], -10, 20, -10, 1389],
    ] as const) {
      it(`addLiquidityByStrategyChunkable drops empty bins for a deposit ${name} a position of the maximum length`, async () => {
        const { user, dlmm, position } = await openWidePosition(1, 1400, [
          [1, 1],
          ...heldRanges,
        ]);
        advanceTimeBy(svm, 10);
        await dlmm.refetchStates();
        const removeTxs = await dlmm.removeLiquidity({
          user,
          position,
          fromBinId: 1,
          toBinId: 1,
          bps: 10_000,
        });
        for (const { instructions } of removeTxs) {
          await sendTransaction(svm, instructions, user);
        }
        await deposit(user, dlmm, position, minBinId, maxBinId);

        const { data } = await fetchPositionV2(rpc, position);
        expect(data.lowerBinId).toBe(lower);
        expect(data.upperBinId).toBe(upper);
      });
    }

    it("rebalancePosition takes any slippage on a position of the maximum length", async () => {
      const { user, dlmm, position } = await openWidePosition(-700, 699, [
        [-700, -695],
        [694, 699],
      ]);
      const { positionData } = await dlmm.getPosition(position);
      const response = await dlmm.simulateRebalancePosition(
        position,
        positionData,
        true,
        true,
        [
          {
            minDeltaId: 1,
            maxDeltaId: 5,
            x0: 1_000_000n,
            y0: 0n,
            deltaX: 0n,
            deltaY: 0n,
            favorXInActiveBin: false,
          },
        ],
        [],
      );
      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(response, 100, user);
      await sendTransaction(
        svm,
        [...initBinArrayInstructions, ...rebalancePositionInstruction],
        user,
      );

      const { data } = await fetchPositionV2(rpc, position);
      expect(data.lowerBinId).toBe(-700);
      expect(data.upperBinId).toBe(699);
    });

    it("addLiquidityByStrategyChunkable moves an empty position without creating the bin arrays in between", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: 1,
        maxBinId: 5,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);
      const [tx] = await dlmm.addLiquidityByStrategyChunkable({
        positionPubKey: position.address,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: 141,
          maxBinId: 145,
        },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);
      expect([...(await readBins(dlmm, 0, 145)).keys()]).not.toContain(100);
    });

    it("addLiquidityByStrategyChunkable deposits below an empty position", async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: 1,
        maxBinId: 5,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);
      const [tx] = await dlmm.addLiquidityByStrategyChunkable({
        positionPubKey: position.address,
        totalXAmount: 0n,
        totalYAmount: 1_000_000_000n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: -145,
          maxBinId: -141,
        },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);

      const { data } = await fetchPositionV2(rpc, position.address);
      expect(data.lowerBinId).toBe(-145);
      expect(data.upperBinId).toBe(-141);
    });
  });

  for (const [name, totalXAmount, totalYAmount, binPerChunk] of [
    ["only X", 1_000_000_000n, 0n, undefined],
    ["only Y in chunks", 0n, 1_000_000_000n, 11],
  ] as const) {
    it(`addLiquidityByWeight2 deposits ${name} over a range around the active bin`, async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, NATIVE_MINT);
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: -15,
        maxBinId: 15,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);

      const txs = await dlmm.addLiquidityByWeight2(
        {
          positionPubKey: position.address,
          totalXAmount,
          totalYAmount,
          xYAmountDistribution: calculateSpotDistribution(
            0,
            Array.from({ length: 31 }, (_, i) => i - 15),
          ),
          user,
          slippage: 0,
        },
        binPerChunk,
      );
      for (const { instructions } of txs) {
        await sendTransaction(svm, instructions, user);
      }

      const { positionData } = await dlmm.getPosition(position.address);
      for (const [deposited, total] of [
        [positionData.totalXAmount, totalXAmount],
        [positionData.totalYAmount, totalYAmount],
      ] as const) {
        expect(total - BigInt(deposited) <= 1_000_000n).toBe(true);
      }
    });
  }

  it("addLiquidityByWeight2 creates every bin array of a chunk", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const createTx = await dlmm.createExtendedEmptyPosition(
      69,
      148,
      position,
      user,
    );
    const binArrayIxs = createTx.instructions.filter(
      (ix) => !containsBytes(ix.data!, INITIALIZE_BIN_ARRAY_DISCRIMINATOR, 0),
    );
    await sendTransaction(svm, binArrayIxs, user);

    const txs = await dlmm.addLiquidityByWeight2(
      {
        positionPubKey: position.address,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        xYAmountDistribution: calculateSpotDistribution(
          0,
          Array.from({ length: 80 }, (_, i) => i + 69),
        ),
        user,
        slippage: 0,
      },
      80,
    );
    for (const { instructions } of txs) {
      await sendTransaction(svm, instructions, user);
    }
  });

  it("addLiquidityByWeight2 rejects a gap after bin id 0", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const createTx = await dlmm.createExtendedEmptyPosition(
      0,
      139,
      position,
      user,
    );
    await sendTransaction(svm, createTx.instructions, user);

    await expect(
      dlmm.addLiquidityByWeight2({
        positionPubKey: position.address,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        xYAmountDistribution: [0, 100, 101].map((binId) => ({
          binId,
          xAmountBpsOfTotal: 3_000,
          yAmountBpsOfTotal: 0,
        })),
        user,
        slippage: 0,
      }),
    ).rejects.toThrow("Discontinuous Bin ID");
  });

  it("addLiquidityByWeight2 adds to an active bin that holds only the deposited token", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const createTx = await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: position,
      totalXAmount: 1_000_000_000n,
      totalYAmount: 0n,
      strategy: {
        strategyType: StrategyType.Spot,
        minBinId: 0,
        maxBinId: 4,
        singleSidedX: true,
      },
      user,
      slippage: 0,
    });
    await sendTransaction(svm, createTx.instructions, user);
    const before = (await dlmm.getActiveBin()).xAmount;

    const [tx] = await dlmm.addLiquidityByWeight2({
      positionPubKey: position.address,
      totalXAmount: 1_000_000_000n,
      totalYAmount: 0n,
      xYAmountDistribution: [
        { binId: 0, xAmountBpsOfTotal: 10_000, yAmountBpsOfTotal: 0 },
      ],
      user,
      slippage: 0,
    });
    await sendTransaction(svm, tx.instructions, user);
    const added = (await dlmm.getActiveBin()).xAmount - before;
    expect(1_000_000_000n - added <= 1n).toBe(true);
  });

  it("addLiquidityByWeight2 skips the bins whose share is too small for a weight", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());
    const position = await generateKeyPairSigner();
    const createTx = await dlmm.createEmptyPosition({
      positionPubKey: position,
      minBinId: -1,
      maxBinId: 2,
      user,
    });
    await sendTransaction(svm, createTx.instructions, user);

    const [tx] = await dlmm.addLiquidityByWeight2({
      positionPubKey: position.address,
      totalXAmount: 100_000_000n,
      totalYAmount: 1_000_000_000n,
      xYAmountDistribution: [
        { binId: -1, xAmountBpsOfTotal: 0, yAmountBpsOfTotal: 10_000 },
        { binId: 0, xAmountBpsOfTotal: 0, yAmountBpsOfTotal: 0 },
        { binId: 1, xAmountBpsOfTotal: 9_999, yAmountBpsOfTotal: 0 },
        { binId: 2, xAmountBpsOfTotal: 1, yAmountBpsOfTotal: 0 },
      ],
      user,
      slippage: 0,
    });
    await sendTransaction(svm, tx.instructions, user);

    const { positionData } = await dlmm.getPosition(position.address);
    const deposits = positionData.positionBinData.map((bin) => [
      Number(bin.positionXAmount) > 99_000_000,
      Number(bin.positionYAmount) > 990_000_000,
    ]);
    expect(deposits).toEqual([
      [false, true],
      [false, false],
      [true, false],
      [false, false],
    ]);
  });

  for (const method of [
    "addLiquidityByWeight2",
    "addLiquidityByStrategyChunkable",
  ] as const) {
    it(`${method} leaves no wrapped SOL account after a deposit without SOL`, async () => {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, NATIVE_MINT);
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createEmptyPosition({
        positionPubKey: position,
        minBinId: 1,
        maxBinId: 5,
        user,
      });
      await sendTransaction(svm, createTx.instructions, user);

      const [tx] = await dlmm[method]({
        positionPubKey: position.address,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 0n,
        xYAmountDistribution: calculateSpotDistribution(0, [1, 2, 3, 4, 5]),
        strategy: { strategyType: StrategyType.Spot, minBinId: 1, maxBinId: 5 },
        user,
        slippage: 0,
      });
      await sendTransaction(svm, tx.instructions, user);

      const [wrappedSol] = await findAssociatedTokenPda({
        mint: NATIVE_MINT,
        owner: user.address,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      });
      expect(svm.getAccount(wrappedSol).exists).toBe(false);
    });
  }

  describe("a wide position without a bin array between its deposits", () => {
    async function openPosition() {
      const user = await createAndFundWallet(svm);
      const dlmm = await newPair(user, await generateKeyPairSigner());
      const position = await generateKeyPairSigner();
      const createTx = await dlmm.createExtendedEmptyPosition(
        -5,
        209,
        position,
        user,
      );
      await sendTransaction(svm, createTx.instructions, user);
      for (const [minBinId, maxBinId, totalYAmount] of [
        [-5, 5, 1_000_000_000n],
        [200, 209, 0n],
      ] as const) {
        const [tx] = await dlmm.addLiquidityByStrategyChunkable({
          positionPubKey: position.address,
          totalXAmount: 1_000_000_000n,
          totalYAmount,
          strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
          user,
          slippage: 0,
        });
        await sendTransaction(svm, tx.instructions, user);
      }
      await swap(svm, true, 100_000_000n, dlmm, user);
      advanceTimeBy(svm, 1);
      await dlmm.refetchStates();
      return { user, dlmm, position: position.address };
    }

    it("removeLiquidity withdraws everything and closes it", async () => {
      const { user, dlmm, position } = await openPosition();
      const txs = await dlmm.removeLiquidity({
        user,
        position,
        fromBinId: -5,
        toBinId: 209,
        bps: 10_000,
        shouldClaimAndClose: true,
      });
      for (const { instructions } of txs) {
        await sendTransaction(svm, instructions, user);
      }
      expect(svm.getAccount(position).exists).toBe(false);
    });

    it("claimAllRewardsByPosition claims its fees", async () => {
      const { user, dlmm, position } = await openPosition();
      const txs = await dlmm.claimAllRewardsByPosition({
        owner: user,
        position: await dlmm.getPosition(position),
      });
      for (const { instructions } of txs) {
        await sendTransaction(svm, instructions, user);
      }
      const { positionData } = await dlmm.getPosition(position);
      expect([positionData.feeX, positionData.feeY]).toEqual([0n, 0n]);
    });
  });

  describe("quotes, orders, pools and oracle", () => {
    async function createPair({
      binStep = 10,
      activeId = 0,
      collectFeeMode = CollectFeeMode.InputOnly,
      feeBps = 100,
    } = {}) {
      const user = await createAndFundWallet(svm);
      const mints = [
        await generateKeyPairSigner(),
        await generateKeyPairSigner(),
      ];
      for (const mint of mints) {
        await createMint(svm, user, 9, mint);
        await mintTo(svm, user, mint.address, user, user.address, 10n ** 12n);
      }
      const [tokenX, tokenY] = mints.map((mint) => mint.address);
      const createTx = await DLMM.createCustomizablePermissionlessLbPair2(
        rpc,
        binStep,
        tokenX,
        tokenY,
        activeId,
        feeBps,
        ActivationType.Timestamp,
        false,
        user,
        undefined,
        undefined,
        ConcreteFunctionType.LimitOrder,
        collectFeeMode,
        { cluster: "localhost" },
      );
      await sendTransaction(svm, createTx.instructions, user);
      const [pairAddress] = await deriveCustomizablePermissionlessLbPair(
        tokenX,
        tokenY,
        programAddress,
      );
      const dlmm = await DLMM.create(rpc, pairAddress, {
        cluster: "localhost",
      });
      advanceTimeBy(svm, 2);
      await dlmm.refetchStates();
      return { user, dlmm, tokenX, tokenY };
    }

    async function deposit(
      dlmm: DLMM,
      user: KeyPairSigner,
      minBinId: number,
      maxBinId: number,
      totalXAmount: bigint,
      totalYAmount: bigint,
    ) {
      const { instructions } =
        await dlmm.initializePositionAndAddLiquidityByStrategy({
          positionPubKey: await generateKeyPairSigner(),
          totalXAmount,
          totalYAmount,
          strategy: { strategyType: StrategyType.Spot, minBinId, maxBinId },
          user,
          slippage: 0,
        });
      await sendTransaction(svm, instructions, user);
      await dlmm.refetchStates();
    }

    it("swapQuote throws when the output amount is 0", async () => {
      const { user, dlmm } = await createPair({
        binStep: 25,
        activeId: -2000,
      });
      await deposit(dlmm, user, -2000, -2000, 0n, 1_000_000n);
      const binArrays = await dlmm.getBinArrayForSwap(true);
      expect(() => dlmm.swapQuote(100n, true, 0, binArrays)).toThrow(
        "output amount is 0",
      );
    });

    it("swapQuote takes the fee from the output in the price impact", async () => {
      const { user, dlmm } = await createPair({
        binStep: 25,
        activeId: 2000,
        collectFeeMode: CollectFeeMode.OnlyY,
        feeBps: 10,
      });
      await deposit(dlmm, user, 2000, 2000, 0n, 1_000_000n);
      const binArrays = await dlmm.getBinArrayForSwap(true);
      for (const inAmount of [1n, 10n, 150n]) {
        const quote = dlmm.swapQuote(inAmount, true, 0, binArrays);
        expect(quote.priceImpact.toNumber()).toBe(0);
      }
    });

    it("swap quotes jump over a wide gap without liquidity", async () => {
      const { user, dlmm, tokenX, tokenY } = await createPair({ binStep: 5 });
      await deposit(dlmm, user, -9, -1, 0n, 1_000n);
      await deposit(dlmm, user, 1, 9, 1_000n, 0n);
      await deposit(dlmm, user, -38_000, -37_991, 0n, 1_000n);
      await deposit(dlmm, user, 37_991, 38_000, 1_000n, 0n);

      for (const swapForY of [true, false]) {
        await dlmm.refetchStates();
        const [inToken, outToken] = swapForY
          ? [tokenX, tokenY]
          : [tokenY, tokenX];
        const binArrays = await dlmm.getBinArrayForSwap(swapForY, 10);
        const searches = vi.spyOn(binArrays, "find");

        const quote = dlmm.swapQuote(50_000_000_000n, swapForY, 0, binArrays);
        const exactOut = dlmm.swapQuoteExactOut(
          quote.outAmount,
          swapForY,
          0,
          binArrays,
        );

        expect(searches.mock.calls.length).toBeLessThan(500);
        expect(quote.binArraysPubkey).toEqual(
          binArrays.map((binArray) => binArray.publicKey),
        );
        expect(exactOut.binArraysPubkey).toEqual(quote.binArraysPubkey);

        const [userTokenOut] = await findAssociatedTokenPda({
          mint: outToken,
          owner: user.address,
          tokenProgram: TOKEN_PROGRAM_ADDRESS,
        });
        const before = getBalance(svm, userTokenOut);
        const tx = await dlmm.swapExactOut({
          inToken,
          outToken,
          outAmount: quote.outAmount,
          maxInAmount: exactOut.maxInAmount,
          lbPair: dlmm.pubkey,
          user,
          binArraysPubkey: exactOut.binArraysPubkey,
        });
        await sendTransaction(svm, tx.instructions, user);
        expect(getBalance(svm, userTokenOut) - before).toBe(quote.outAmount);
      }
    });

    it("getBins reports the bin array version the program writes", async () => {
      const { user, dlmm } = await createPair();
      const readVersion = async () =>
        (await dlmm.getBinsBetweenLowerAndUpperBound(0, 0)).bins[0].version;
      const versionBefore = await readVersion();
      await sendTransaction(
        svm,
        await dlmm.initializeBinArrays([0n], user),
        user,
      );
      expect(await readVersion()).toBe(2);
      expect(versionBefore).toBe(2);
      expect(BIN_ARRAY_DEFAULT_VERSION).toBe(2);
    });

    it("increaseOracleLength reaches the maximum length in one transaction", async () => {
      const { user, dlmm } = await createPair();
      const { instructions } = await dlmm.increaseOracleLength(400n, user);
      await sendTransaction(svm, instructions, user);
      expect((await dlmm.getOracle()).metadata.length).toBe(500n);
    });

    it("a filled limit order is fulfilled once a later order in its bin is processed", async () => {
      const { user, dlmm } = await createPair();
      const place = async (amount: bigint) => {
        const limitOrder = await generateKeyPairSigner();
        const { instructions } = await dlmm.placeLimitOrder({
          owner: user.address,
          sender: user,
          payer: user,
          limitOrder,
          params: {
            isAskSide: false,
            relativeBin: null,
            bins: [{ id: 0, amount }],
          },
        });
        await sendTransaction(svm, instructions, user);
        return limitOrder.address;
      };
      const expectFilled = async (
        limitOrder: Address,
        expectedStatus: LimitOrderStatus,
      ) => {
        const { status, unfilledAmountY } = (
          await dlmm.getLimitOrder(limitOrder)
        ).limitOrderData.limitOrderBinData[0];
        expect(status).toBe(expectedStatus);
        expect(unfilledAmountY).toBe("0");
      };

      const first = await place(1_000_000n);
      await swap(svm, true, 10_000_000n, dlmm, user);
      await expectFilled(first, LimitOrderStatus.PartialFilled);
      await place(1_000_000n);
      await expectFilled(first, LimitOrderStatus.PartialFilled);
      await swap(svm, true, 1_000n, dlmm, user);
      await expectFilled(first, LimitOrderStatus.Fulfilled);
    });

    it("createCustomizablePermissionlessLbPair accepts a fee that needs a power factor", async () => {
      const user = await createAndFundWallet(svm);
      const mints = [
        await generateKeyPairSigner(),
        await generateKeyPairSigner(),
      ];
      for (const mint of mints) {
        await createMint(svm, user, 9, mint);
        await mintTo(svm, user, mint.address, user, user.address, 1_000n);
      }
      const [tokenX, tokenY] = mints.map((mint) => mint.address);
      const { instructions } =
        await DLMM.createCustomizablePermissionlessLbPair(
          rpc,
          10,
          tokenX,
          tokenY,
          0,
          100,
          ActivationType.Timestamp,
          false,
          user,
          undefined,
          undefined,
          undefined,
          undefined,
          { cluster: "localhost" },
        );
      await sendTransaction(svm, instructions, user);
      const [pairAddress] = await deriveCustomizablePermissionlessLbPair(
        tokenX,
        tokenY,
        programAddress,
      );
      const { parameters } = (await fetchLbPair(rpc, pairAddress)).data;
      expect([parameters.baseFactor, parameters.baseFeePowerFactor]).toEqual([
        10_000, 1,
      ]);
    });

    it("getPairPubkeyIfExists returns no limit order pair for liquidity mining", async () => {
      const { dlmm, tokenX, tokenY } = await createPair();
      const { binStep, parameters } = dlmm.lbPair;
      const [pairKey] = await deriveLbPair2(
        tokenX,
        tokenY,
        binStep,
        parameters.baseFactor,
        programAddress,
      );
      const pairAccount = svm.getAccount(dlmm.pubkey);
      assertAccountExists(pairAccount);
      svm.setAccount({ ...pairAccount, address: pairKey });

      const find = (type?: ConcreteFunctionType) =>
        DLMM.getPairPubkeyIfExists(
          rpc,
          tokenX,
          tokenY,
          binStep,
          parameters.baseFactor,
          parameters.baseFeePowerFactor,
          type,
          undefined,
          { cluster: "localhost" },
        );
      expect(await find(ConcreteFunctionType.LiquidityMining)).toBeNull();
      expect(await find(ConcreteFunctionType.LimitOrder)).toBe(pairKey);
      expect(await find()).toBe(pairKey);
    });

    it("placeLimitOrder leaves out a bitmap extension that does not exist", async () => {
      const { user, dlmm } = await createPair({ binStep: 8, activeId: 35_800 });
      await sendTransaction(
        svm,
        await dlmm.initializeBinArrays([512n], user),
        user,
      );
      const { instructions } = await dlmm.placeLimitOrder({
        owner: user.address,
        sender: user,
        payer: user,
        limitOrder: await generateKeyPairSigner(),
        params: {
          isAskSide: true,
          relativeBin: { activeId: 35_800, maxActiveBinSlippage: 60 },
          bins: [{ id: 5, amount: 1_000_000n }],
        },
      });
      await sendTransaction(svm, instructions, user);
      expect(
        (await dlmm.getLimitOrderByUserAndLbPair(user.address)).length,
      ).toBe(1);
    });

    it("getEmissionRate reports a reward as ended at its end time", async () => {
      const { dlmm } = await createPair();
      const rewardDurationEnd = dlmm.clock.unixTimestamp;
      dlmm.lbPair = {
        ...dlmm.lbPair,
        rewardInfos: dlmm.lbPair.rewardInfos.map((rewardInfo) => ({
          ...rewardInfo,
          rewardRate: 1n << 64n,
          rewardDurationEnd,
        })),
      };
      expect(dlmm.getEmissionRate()).toEqual({
        rewardOne: undefined,
        rewardTwo: undefined,
      });
    });

    it("ADMIN names the admin of the deployed program on devnet", () => {
      expect(ADMIN.devnet).toBe("3YyYuJDv6nxq94DLioHnh6dizBDy5vjhnbipUTNU4z6r");
    });
  });
});
