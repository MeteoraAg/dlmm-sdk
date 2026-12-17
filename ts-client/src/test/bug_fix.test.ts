import {
  fetchEncodedAccount,
  generateKeyPairSigner,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import { DLMM } from "../dlmm";
import {
  ConcreteFunctionType,
  LBCLMM_PROGRAM_IDS,
  NATIVE_MINT,
} from "../dlmm/constants";
import {
  deriveBinArray,
  deriveCustomizablePermissionlessLbPair,
  deriveEventAuthority,
} from "../dlmm/helpers";
import { pow } from "../dlmm/helpers/u64xu64_math";
import { StrategyType } from "../dlmm/types";
import {
  decodeBinArray,
  fetchLbPair,
  getGoToABinInstruction,
} from "../generated";
import { swap } from "./helper";
import {
  advanceTimeBy,
  createMint,
  createSvmRpc,
  getOrCreateAssociatedTokenAccount,
  initializeSVM,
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

  const activeId = 0;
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

      const bins = await (dlmm as any).getBins(
        dlmm.pubkey,
        0,
        10,
        9,
        9,
        undefined,
        binArray,
      );
      expect(bins.some((bin: any) => bin.xAmount !== "0")).toBe(true);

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
});
