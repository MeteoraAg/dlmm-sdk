import { generateKeyPairSigner, type KeyPairSigner } from "@solana/kit";
import type { LiteSVM } from "litesvm";
import { DLMM } from "../src/dlmm";
import {
  ConcreteFunctionType,
  LBCLMM_PROGRAM_IDS,
  MINIMUM_LIQUIDITY,
} from "../src/constants";
import {
  type BinDepositState,
  deriveCustomizablePermissionlessLbPair,
  findBinsBelowMinimumLiquidity,
} from "../src/helpers";
import { toAmountsBothSideByStrategy } from "../src/math";
import { type Clock, type LbPair, StrategyType } from "../src/types";
import {
  createAndFundWallet,
  createMint,
  createSvmRpc,
  expectProgramError,
  getOrCreateAssociatedTokenAccount,
  initializeSVM,
  mintTo,
  sendTransaction,
} from "./helpers";

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];
const INVALID_MINIMUM_LIQUIDITY = "0x17b4";

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

const unitPair = { activeId: 0, binStep: 10 } as LbPair;
const unitClock = { unixTimestamp: 0n } as Clock;

async function createPair(user: KeyPairSigner, activeId: number) {
  const mintX = await generateKeyPairSigner();
  const mintY = await generateKeyPairSigner();
  for (const mint of [mintX, mintY]) {
    await createMint(svm, user, 9, mint);
    await getOrCreateAssociatedTokenAccount(
      svm,
      user,
      mint.address,
      user.address,
    );
    await mintTo(
      svm,
      user,
      mint.address,
      user,
      user.address,
      1_000_000_000_000n,
    );
  }

  const initTx = await DLMM.createCustomizablePermissionlessLbPair2(
    rpc,
    10,
    mintX.address,
    mintY.address,
    activeId,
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
  await sendTransaction(svm, initTx.instructions, user);

  const [pairAddress] = await deriveCustomizablePermissionlessLbPair(
    mintX.address,
    mintY.address,
    programAddress,
  );
  return pairAddress;
}

async function deposit(
  dlmm: DLMM,
  user: KeyPairSigner,
  minBinId: number,
  maxBinId: number,
  totalXAmount: bigint,
  totalYAmount: bigint,
  singleSidedX: boolean,
) {
  const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
    positionPubKey: await generateKeyPairSigner(),
    totalXAmount,
    totalYAmount,
    strategy: {
      minBinId,
      maxBinId,
      strategyType: StrategyType.BidAsk,
      singleSidedX,
    },
    user,
    slippage: 1,
  });
  return () => sendTransaction(svm, tx.instructions, user).then(() => {});
}

describe("findBinsBelowMinimumLiquidity", () => {
  beforeAll(() => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);
  });

  it("does not flag 1 Y in an empty bin or a bin with both amounts zero", () => {
    expect(
      findBinsBelowMinimumLiquidity(
        [
          { binId: 5, amountX: 0n, amountY: 1n },
          { binId: 6, amountX: 0n, amountY: 0n },
        ],
        unitPair,
        unitClock,
      ),
    ).toHaveLength(0);
  });

  it("flags a tiny X deposit at a low price", () => {
    const amounts = [{ binId: -6900, amountX: 1_000_000n, amountY: 0n }];
    expect(
      findBinsBelowMinimumLiquidity(
        amounts,
        { activeId: 0, binStep: 25 } as LbPair,
        unitClock,
      ),
    ).toHaveLength(1);
  });

  it("flags a deposit whose minted share is below the minimum", () => {
    const amounts = [{ binId: 5, amountX: 0n, amountY: 1n }];
    const binStates = new Map<number, BinDepositState>([
      [5, { xAmount: 0n, yAmount: 100n, supply: MINIMUM_LIQUIDITY * 50n }],
    ]);
    expect(
      findBinsBelowMinimumLiquidity(amounts, unitPair, unitClock, binStates),
    ).toHaveLength(1);
  });

  it("lets an existing position share cover the same top-up", () => {
    const amounts = [{ binId: 5, amountX: 0n, amountY: 1n }];
    const binStates = new Map<number, BinDepositState>([
      [
        5,
        {
          xAmount: 0n,
          yAmount: 100n,
          supply: MINIMUM_LIQUIDITY * 50n,
          positionShare: MINIMUM_LIQUIDITY,
        },
      ],
    ]);
    expect(
      findBinsBelowMinimumLiquidity(amounts, unitPair, unitClock, binStates),
    ).toHaveLength(0);
  });

  it("agrees with the program on a strategy deposit", async () => {
    const user = await createAndFundWallet(svm);
    const dlmm = await DLMM.create(rpc, await createPair(user, -6000), {
      cluster: "localhost",
    });
    const { activeId, binStep } = dlmm.lbPair;
    const minBinId = activeId + 1;
    const maxBinId = activeId + 69;

    const flaggedBins = (totalXAmount: bigint) =>
      findBinsBelowMinimumLiquidity(
        toAmountsBothSideByStrategy(
          activeId,
          binStep,
          minBinId,
          maxBinId,
          totalXAmount,
          0n,
          0n,
          0n,
          StrategyType.BidAsk,
          dlmm.tokenX.mint,
          dlmm.tokenY.mint,
          dlmm.clock,
          true,
        ),
        dlmm.lbPair,
        dlmm.clock,
      );

    expect(flaggedBins(100_000n).length).toBeGreaterThan(0);
    const rejected = await deposit(
      dlmm,
      user,
      minBinId,
      maxBinId,
      100_000n,
      0n,
      true,
    );
    await expectProgramError(rejected, INVALID_MINIMUM_LIQUIDITY);

    expect(flaggedBins(1_000_000n)).toHaveLength(0);
    const accepted = await deposit(
      dlmm,
      user,
      minBinId,
      maxBinId,
      1_000_000n,
      0n,
      true,
    );
    await accepted();
  });

  it("counts the composition fee in the active bin", async () => {
    const user = await createAndFundWallet(svm);
    const pairAddress = await createPair(user, -6000);
    let dlmm = await DLMM.create(rpc, pairAddress, { cluster: "localhost" });
    const activeId = dlmm.lbPair.activeId;

    const seed = await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: await generateKeyPairSigner(),
      totalXAmount: 0n,
      totalYAmount: 600_000_000_000n,
      strategy: {
        minBinId: activeId - 5,
        maxBinId: activeId,
        strategyType: StrategyType.Spot,
      },
      user,
      slippage: 1,
    });
    await sendTransaction(svm, seed.instructions, user);

    dlmm = await DLMM.create(rpc, pairAddress, { cluster: "localhost" });
    const { bins } = await dlmm.getBinsBetweenLowerAndUpperBound(
      activeId,
      activeId,
    );
    const binStates = new Map<number, BinDepositState>([[activeId, bins[0]]]);
    expect(bins[0].xAmount).toBe(0n);
    expect(bins[0].yAmount).toBeGreaterThan(0n);

    const inactivePair = {
      ...dlmm.lbPair,
      activeId: activeId + 1000,
    } as LbPair;
    const isFlagged = (amountX: bigint, lbPair: LbPair) =>
      findBinsBelowMinimumLiquidity(
        [{ binId: activeId, amountX, amountY: 0n }],
        lbPair,
        dlmm.clock,
        binStates,
      ).length > 0;
    const smallestAccepted = (lbPair: LbPair) => {
      let low = 1n;
      let high = 1_000_000_000n;
      while (low < high) {
        const mid = (low + high) / 2n;
        if (isFlagged(mid, lbPair)) low = mid + 1n;
        else high = mid;
      }
      return low;
    };

    const withFee = smallestAccepted(dlmm.lbPair);
    const withoutFee = smallestAccepted(inactivePair);
    expect(withFee).toBeGreaterThan(withoutFee);

    const withoutFeeThreshold = await deposit(
      dlmm,
      user,
      activeId,
      activeId,
      withoutFee,
      0n,
      true,
    );
    await expectProgramError(withoutFeeThreshold, INVALID_MINIMUM_LIQUIDITY);

    const below = await deposit(
      dlmm,
      user,
      activeId,
      activeId,
      withFee - 1n,
      0n,
      true,
    );
    await expectProgramError(below, INVALID_MINIMUM_LIQUIDITY);

    const atThreshold = await deposit(
      dlmm,
      user,
      activeId,
      activeId,
      withFee,
      0n,
      true,
    );
    await atThreshold();
  });
});
