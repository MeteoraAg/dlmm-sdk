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
import { deriveCustomizablePermissionlessLbPair } from "../dlmm/helpers";
import { StrategyType } from "../dlmm/types";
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

  const binStep = 10;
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
});
