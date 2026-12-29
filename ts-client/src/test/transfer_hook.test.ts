import {
  address,
  assertAccountExists,
  generateKeyPairSigner,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  findExtraAccountMetaListPda,
  getExtraAccountMetasEncoder,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { DLMM } from "../dlmm";
import {
  ConcreteFunctionType,
  FunctionType,
  LBCLMM_PROGRAM_IDS,
} from "../dlmm/constants";
import {
  deriveCustomizablePermissionlessLbPair,
  deriveTokenBadge,
} from "../dlmm/helpers";
import { ActivationType, StrategyType } from "../dlmm/types";
import {
  getInitializeTokenBadgeInstruction,
  getLbPairEncoder,
} from "../generated";
import {
  advanceTimeBy,
  createAndFundWallet,
  createSvmRpc,
  createToken2022Mint,
  getBalance,
  initializeSVM,
  LOCAL_ADMIN_KEYPAIR,
  mintTo,
  sendTransaction,
} from "./helpers";
import { createWhitelistOperator, OperatorPermission } from "./helper";

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];
const opt = { cluster: "localhost" as const };
// A builtin that accepts any instruction, so it can stand in for a hook program
const HOOK_PROGRAM = address("ComputeBudget111111111111111111111111111111");
// sha256("spl-transfer-hook-interface:execute")[..8]
const EXECUTE_DISCRIMINATOR = [105, 37, 101, 197, 75, 251, 102, 26];

const svm = initializeSVM();
const rpc = createSvmRpc(svm);

/** Creates a mint whose hook takes an account derived from the owners of both token accounts and the authority. */
async function createHookMint(
  payer: KeyPairSigner,
  operator: Address,
): Promise<Address> {
  const mint = await createToken2022Mint(svm, payer, [
    { type: "TransferHook", programAddress: HOOK_PROGRAM },
  ]);
  const [list] = await findExtraAccountMetaListPda(
    { mint },
    { programAddress: HOOK_PROGRAM },
  );
  // A u32 count and one meta, after the u64 discriminator and u32 length
  const data = new Uint8Array(
    getExtraAccountMetasEncoder().encode([
      {
        config: {
          __kind: "ProgramPda",
          seeds: [
            // The owners of the source, account 0, and the destination, account 2
            {
              __kind: "AccountData",
              accountIndex: 0,
              dataIndex: 32,
              length: 32,
            },
            {
              __kind: "AccountData",
              accountIndex: 2,
              dataIndex: 32,
              length: 32,
            },
            { __kind: "AccountKey", index: 3 },
          ],
        },
        isSigner: false,
        isWritable: false,
      },
    ]),
  );
  data.set(EXECUTE_DISCRIMINATOR);
  new DataView(data.buffer).setUint32(8, data.length - (8 + 4), true);
  svm.setAccount({
    address: list,
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    programAddress: HOOK_PROGRAM,
    space: BigInt(data.length),
  });

  const [tokenBadge] = await deriveTokenBadge(mint, programAddress);
  await sendTransaction(
    svm,
    [
      getInitializeTokenBadgeInstruction(
        {
          tokenBadge,
          tokenMint: mint,
          signer: payer,
          payer,
          operator,
        },
        { programAddress },
      ),
    ],
    payer,
  );
  return mint;
}

describe("a pair of tokens with hooks that depend on the transfer", () => {
  let admin: KeyPairSigner;
  let operator: Address;
  let user: KeyPairSigner;
  let tokenX: Address;
  let tokenY: Address;
  let dlmm: DLMM;
  let position: Address;

  async function balance(mint: Address, owner: Address) {
    const [ata] = await findAssociatedTokenPda({
      mint,
      owner,
      tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    });
    return getBalance(svm, ata);
  }

  async function createWalletWith(...mints: Address[]) {
    const wallet = await createAndFundWallet(svm);
    for (const mint of mints) {
      await mintTo(
        svm,
        admin,
        mint,
        admin,
        wallet.address,
        1_000_000_000_000n,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
    }
    return wallet;
  }

  async function createPair(activationPoint?: bigint) {
    [tokenX, tokenY] = [
      await createHookMint(admin, operator),
      await createHookMint(admin, operator),
    ];
    user = await createWalletWith(tokenX, tokenY);
    const { instructions } = await DLMM.createCustomizablePermissionlessLbPair2(
      rpc,
      10,
      tokenX,
      tokenY,
      0,
      100,
      ActivationType.Timestamp,
      false,
      user,
      activationPoint,
      false,
      ConcreteFunctionType.LimitOrder,
      undefined,
      opt,
    );
    await sendTransaction(svm, instructions, user);
    const [pair] = await deriveCustomizablePermissionlessLbPair(
      tokenX,
      tokenY,
      programAddress,
    );
    dlmm = await DLMM.create(rpc, pair, opt);

    // Liquidity can leave the pair one second after its activation
    advanceTimeBy(svm, 1);
  }

  async function openPosition() {
    const positionKeypair = await generateKeyPairSigner();
    position = positionKeypair.address;
    const { instructions: depositInstructions } =
      await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: positionKeypair,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 1_000_000_000n,
        strategy: {
          strategyType: StrategyType.Spot,
          minBinId: -10,
          maxBinId: 10,
        },
        user,
        slippage: 0,
      });
    await sendTransaction(svm, depositInstructions, user);
    await dlmm.refetchStates();
  }

  async function swapBothWays() {
    for (const [inToken, outToken] of [
      [tokenX, tokenY],
      [tokenY, tokenX],
    ]) {
      const swapper = await createWalletWith(inToken);
      const { instructions } = await dlmm.swap({
        inToken,
        outToken,
        inAmount: 1_000_000n,
        minOutAmount: 0n,
        lbPair: dlmm.pubkey,
        user: swapper,
        binArraysPubkey: (
          await dlmm.getBinArrayForSwap(inToken === tokenX)
        ).map(({ publicKey }) => publicKey),
      });
      await sendTransaction(svm, instructions, swapper);
      expect(await balance(outToken, swapper.address)).toBeGreaterThan(0n);
    }
  }

  beforeAll(async () => {
    admin = LOCAL_ADMIN_KEYPAIR;
    operator = await createWhitelistOperator(
      svm,
      admin,
      admin.address,
      [OperatorPermission.InitializeTokenBadge],
      programAddress,
    );
  });

  describe("with limit orders", () => {
    beforeAll(async () => {
      await createPair();
      await openPosition();
    });

    it("createMultiple and refetchStates read the pair", async () => {
      const [pair] = await DLMM.createMultiple(rpc, [dlmm.pubkey], opt);
      await pair.refetchStates();
      expect(pair.tokenX.transferHookAccountMetas).toHaveLength(3);
    });

    it("deposits by strategy and by weight", async () => {
      const deposit = {
        positionPubKey: position,
        totalXAmount: 1_000_000_000n,
        totalYAmount: 1_000_000_000n,
        user,
        slippage: 0,
      };
      const strategy = {
        strategyType: StrategyType.Spot,
        minBinId: -10,
        maxBinId: 10,
      };
      const transactions = [
        await dlmm.addLiquidityByStrategy({ ...deposit, strategy }),
        ...(await dlmm.addLiquidityByStrategyChunkable({
          ...deposit,
          strategy,
        })),
        ...(await dlmm.addLiquidityByWeight2({
          ...deposit,
          xYAmountDistribution: [
            {
              binId: -1,
              xAmountBpsOfTotal: 0,
              yAmountBpsOfTotal: 10_000,
            },
            { binId: 0, xAmountBpsOfTotal: 0, yAmountBpsOfTotal: 0 },
            { binId: 1, xAmountBpsOfTotal: 10_000, yAmountBpsOfTotal: 0 },
          ],
        })),
      ];
      for (const { instructions } of transactions) {
        const before = await balance(tokenX, user.address);
        await sendTransaction(svm, instructions, user);
        expect(await balance(tokenX, user.address)).toBeLessThan(before);
      }
    });

    it("deposits token Y from a wallet without an account of token X", async () => {
      const wallet = await createWalletWith(tokenY);
      const { instructions } =
        await dlmm.initializePositionAndAddLiquidityByStrategy({
          positionPubKey: await generateKeyPairSigner(),
          totalXAmount: 0n,
          totalYAmount: 1_000_000n,
          strategy: {
            strategyType: StrategyType.Spot,
            minBinId: -10,
            maxBinId: -1,
          },
          user: wallet,
          slippage: 0,
        });
      await sendTransaction(svm, instructions, wallet);
    });

    it("swaps an exact input", swapBothWays);

    it("swaps for an exact output and within a price impact", async () => {
      for (const [inToken, outToken] of [
        [tokenX, tokenY],
        [tokenY, tokenX],
      ]) {
        const swapper = await createWalletWith(inToken);
        const swap = {
          inToken,
          outToken,
          lbPair: dlmm.pubkey,
          user: swapper,
          binArraysPubkey: (
            await dlmm.getBinArrayForSwap(inToken === tokenX)
          ).map(({ publicKey }) => publicKey),
        };
        for (const { instructions } of [
          await dlmm.swapExactOut({
            ...swap,
            outAmount: 1_000n,
            maxInAmount: 1_000_000n,
          }),
          await dlmm.swapWithPriceImpact({
            ...swap,
            inAmount: 1_000n,
            priceImpact: 100,
          }),
        ]) {
          const before = await balance(outToken, swapper.address);
          await sendTransaction(svm, instructions, swapper);
          expect(await balance(outToken, swapper.address)).toBeGreaterThan(
            before,
          );
        }
      }
    });

    it.each([true, false])(
      "places and cancels a limit order with isAskSide %s",
      async (isAskSide) => {
        const wallet = await createWalletWith(isAskSide ? tokenX : tokenY);
        const limitOrder = await generateKeyPairSigner();
        const id = isAskSide ? 5 : -5;
        const { instructions: placeInstructions } = await dlmm.placeLimitOrder({
          owner: wallet.address,
          sender: wallet,
          payer: wallet,
          limitOrder,
          params: {
            isAskSide,
            relativeBin: null,
            bins: [{ id, amount: 1_000_000n }],
          },
        });
        await sendTransaction(svm, placeInstructions, wallet);

        const { instructions: cancelInstructions } =
          await dlmm.cancelLimitOrder({
            limitOrderPubkey: limitOrder.address,
            owner: wallet,
            rentReceiver: wallet.address,
            binIds: [id],
          });
        await sendTransaction(svm, cancelInstructions, wallet);
        expect(await balance(isAskSide ? tokenX : tokenY, wallet.address)).toBe(
          1_000_000_000_000n,
        );
      },
    );

    it("rebalances a position into more and into less liquidity", async () => {
      for (const x0 of [1_000_000n, 0n]) {
        const { positionData } = await dlmm.getPosition(position);
        const response = await dlmm.simulateRebalancePosition(
          position,
          positionData,
          true,
          true,
          x0 === 0n
            ? []
            : [
                {
                  minDeltaId: 1,
                  maxDeltaId: 5,
                  x0,
                  y0: 0n,
                  deltaX: 0n,
                  deltaY: 0n,
                  favorXInActiveBin: false,
                },
              ],
          x0 === 0n ? [{ minBinId: 1, maxBinId: 5, bps: 5_000 }] : [],
        );
        const { rebalancePositionInstruction } = await dlmm.rebalancePosition(
          response,
          0,
          user,
        );
        await sendTransaction(svm, rebalancePositionInstruction, user);
      }
    });

    it("claims fees, then removes the liquidity and closes the position", async () => {
      await swapBothWays();
      const lbPosition = await dlmm.getPosition(position);
      const before = await balance(tokenX, user.address);
      for (const { instructions } of await dlmm.claimSwapFee({
        owner: user,
        position: lbPosition,
      })) {
        await sendTransaction(svm, instructions, user);
      }
      const claimed = await balance(tokenX, user.address);
      expect(claimed).toBeGreaterThan(before);

      await swapBothWays();
      for (const { instructions } of await dlmm.removeLiquidity({
        user,
        position,
        fromBinId: -10,
        toBinId: 10,
        bps: 10_000,
        shouldClaimAndClose: true,
      })) {
        await sendTransaction(svm, instructions, user);
      }
      expect(await balance(tokenX, user.address)).toBeGreaterThan(claimed);
      expect(svm.getAccount(position).exists).toBe(false);
    });
  });

  it("claims rewards with a claim, a rebalance and a closed position", async () => {
    await createPair();
    const rewardMint = await createHookMint(admin, operator);
    await mintTo(
      svm,
      admin,
      rewardMint,
      admin,
      dlmm.pubkey,
      1_000_000_000n,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    const [rewardVault] = await findAssociatedTokenPda({
      mint: rewardMint,
      owner: dlmm.pubkey,
      tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    });
    // The program no longer creates or funds rewards, but still pays the ones that pairs have
    const pairAccount = svm.getAccount(dlmm.pubkey);
    assertAccountExists(pairAccount);
    const now = svm.getClock().unixTimestamp;
    svm.setAccount({
      ...pairAccount,
      data: new Uint8Array(
        getLbPairEncoder().encode({
          ...dlmm.lbPair,
          parameters: {
            ...dlmm.lbPair.parameters,
            functionType: FunctionType.LiquidityMining,
          },
          rewardInfos: [
            {
              mint: rewardMint,
              vault: rewardVault,
              funder: admin.address,
              rewardDuration: 86_400n,
              rewardDurationEnd: now + 86_400n,
              rewardRate: 1_000n << 64n,
              lastUpdateTime: now,
              cumulativeSecondsWithEmptyLiquidityReward: 0n,
            },
            dlmm.lbPair.rewardInfos[1],
          ],
        }),
      ),
    });
    dlmm = await DLMM.create(rpc, dlmm.pubkey, opt);
    await openPosition();

    for (const claim of [
      async () =>
        dlmm.claimLMReward({
          owner: user,
          position: await dlmm.getPosition(position),
        }),
      async () => {
        const { positionData } = await dlmm.getPosition(position);
        const response = await dlmm.simulateRebalancePosition(
          position,
          positionData,
          true,
          true,
          [],
          [{ minBinId: 0, maxBinId: 5, bps: 5_000 }],
        );
        const { rebalancePositionInstruction } = await dlmm.rebalancePosition(
          response,
          0,
          user,
        );
        return [{ instructions: rebalancePositionInstruction }];
      },
      () =>
        dlmm.removeLiquidity({
          user,
          position,
          fromBinId: -10,
          toBinId: 10,
          bps: 10_000,
          shouldClaimAndClose: true,
        }),
    ]) {
      advanceTimeBy(svm, 60);
      const before = await balance(rewardMint, user.address);
      for (const { instructions } of await claim()) {
        await sendTransaction(svm, instructions, user);
      }
      expect(await balance(rewardMint, user.address)).toBeGreaterThan(before);
    }
  });

  it("seeds liquidity for an owner without a token account", async () => {
    await createPair(svm.getClock().unixTimestamp + 60n);
    const seeder = await createWalletWith(tokenX);
    const singleBinOwner = (await generateKeyPairSigner()).address;
    const { instructions } = await dlmm.seedLiquiditySingleBin(
      seeder,
      await generateKeyPairSigner(),
      1_000_000n,
      1.005,
      true,
      singleBinOwner,
      singleBinOwner,
      seeder,
      0n,
      true,
    );
    await sendTransaction(svm, instructions, seeder);
    expect(await balance(tokenX, singleBinOwner)).toBe(1n);

    const owner = (await generateKeyPairSigner()).address;
    const seed = await dlmm.seedLiquidity(
      owner,
      1_000_000_000n,
      0.6,
      1.01,
      1.1,
      await generateKeyPairSigner(),
      seeder,
      owner,
      seeder,
      0n,
      true,
    );
    for (const seedInstructions of [
      seed.sendPositionOwnerTokenProveIxs,
      ...seed.initializeBinArraysAndPositionIxs,
      ...seed.addLiquidityIxs,
    ]) {
      await sendTransaction(svm, seedInstructions, seeder);
    }
    expect(await balance(tokenX, owner)).toBe(1n);
  });
});
