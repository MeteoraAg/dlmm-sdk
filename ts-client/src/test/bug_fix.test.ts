import {
  assertAccountExists,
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
import type { LiteSVM } from "litesvm";
import { DLMM } from "../dlmm";
import {
  BIN_ARRAY_FEE,
  ConcreteFunctionType,
  DEFAULT_BIN_PER_POSITION,
  LBCLMM_PROGRAM_IDS,
  NATIVE_MINT,
} from "../dlmm/constants";
import {
  binIdToBinArrayIndex,
  calculatePositionSize,
  calculateSpotDistribution,
  deriveBinArray,
  deriveBinArrayBitmapExtension,
  deriveCustomizablePermissionlessLbPair,
  deriveEventAuthority,
  deriveLbPair2,
  fromWeightDistributionToAmount,
  getBinArrayLowerUpperBinId,
  getPriceOfBinByBinId,
  getQPriceFromId,
  getTokenDecimals,
  toAmountsBothSideByStrategy,
  wrapPosition,
} from "../dlmm/helpers";
import { pow } from "../dlmm/helpers/u64xu64_math";
import {
  ActivationType,
  type BinLiquidity,
  ResizeSide,
  StrategyType,
} from "../dlmm/types";
import {
  decodeBinArray,
  fetchLbPair,
  fetchPositionV2,
  getBinArrayDecoder,
  getGoToABinInstruction,
  getInitializeBinArrayBitmapExtensionInstruction,
  getLbPairEncoder,
  getPositionV2Decoder,
  getPositionV2Encoder,
  INITIALIZE_BIN_ARRAY_DISCRIMINATOR,
  type PositionV2,
} from "../generated";
import { swap } from "./helper";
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

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];

async function createMintAndPair(
  mintA: KeyPairSigner | Address,
  mintB: KeyPairSigner | Address,
  keypair: KeyPairSigner,
  binStep = 10,
  activeId = 0,
) {
  const mintAAddress = typeof mintA === "string" ? mintA : mintA.address;
  const mintBAddress = typeof mintB === "string" ? mintB : mintB.address;

  for (const mint of [mintA, mintB]) {
    if (typeof mint !== "string") {
      await createMint(svm, keypair, 9, mint);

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
    null,
    null,
    ConcreteFunctionType.LimitOrder,
    null,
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

async function newPair(
  user: KeyPairSigner,
  mintY: KeyPairSigner | Address,
  activeId = 0,
) {
  const mintX = await generateKeyPairSigner();
  const pairAddress = await createMintAndPair(mintX, mintY, user, 10, activeId);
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
    );
    // position has no liquidity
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

  it("addLiquidityByStrategyChunkable reads an omitted slippage as 0", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await newPair(user, await generateKeyPairSigner());

    const deposit = {
      positionPubKey: (await generateKeyPairSigner()).address,
      totalXAmount: BigInt(10e9),
      totalYAmount: BigInt(10e9),
      strategy: { minBinId: -5, maxBinId: 5, strategyType: StrategyType.Spot },
      user,
    };

    expect(await dlmm.addLiquidityByStrategyChunkable(deposit)).toEqual(
      await dlmm.addLiquidityByStrategyChunkable({ ...deposit, slippage: 0 }),
    );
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
          binArrayBitmapExtension: null,
          fromBinArray: null,
          toBinArray: null,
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

      const bins: BinLiquidity[] = await (dlmm as any).getBins(
        dlmm.pubkey,
        0,
        10,
        9,
        9,
        undefined,
        binArray,
      );
      expect(bins.some((bin) => bin.xAmount !== 0n)).toBe(true);

      const missing = await (dlmm as any).binArraysToBeCreate(-1n, 1n);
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
        const bin = bins.get(binId);
        expect([binId, bin.amountX, bin.amountY]).toEqual([
          binId,
          expected?.amountX ?? 0n,
          expected?.amountY ?? 0n,
        ]);
      }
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
        null,
        null,
        ConcreteFunctionType.LimitOrder,
        null,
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
        const bin = bins.get(binId);
        expect([feeBps, binId, bin.amountX, bin.amountY]).toEqual([
          feeBps,
          binId,
          expected.amountX,
          expected.amountY,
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
    ).toBeCloseTo(BIN_ARRAY_FEE, 8);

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

  it("seedLiquidity initializes each bin array once", async () => {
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
            (byte, i) => ix.data[i] === byte,
          ),
      )
      .map((ix) => ix.accounts[1].address);
    expect(new Set(initialized).size).toBe(initialized.length);
    expect(seed.costBreakdown.totalBinArraysCount).toBe(
      BigInt(initialized.length),
    );
  });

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
});
