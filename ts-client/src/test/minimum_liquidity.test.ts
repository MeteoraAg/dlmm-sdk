import {
  createAssociatedTokenAccountIdempotent,
  createMint,
  mintTo,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import BN from "bn.js";
import { DLMM } from "../dlmm";
import {
  ConcreteFunctionType,
  LBCLMM_PROGRAM_IDS,
  MINIMUM_LIQUIDITY,
} from "../dlmm/constants";
import {
  type BinDepositState,
  deriveCustomizablePermissionlessLbPair,
  findBinsBelowMinimumLiquidity,
  toAmountsBothSideByStrategy,
} from "../dlmm/helpers";
import { type Clock, type LbPair, StrategyType } from "../dlmm/types";

const connection = new Connection("http://127.0.0.1:8899", "confirmed");

const programId = new PublicKey(LBCLMM_PROGRAM_IDS["localhost"]);
const INVALID_MINIMUM_LIQUIDITY = 6068;

const unitPair = { activeId: 0, binStep: 10 } as LbPair;
const unitClock = { unixTimestamp: new BN(0) } as Clock;

async function createUser() {
  const user = Keypair.generate();
  const txSig = await connection.requestAirdrop(user.publicKey, 10e9);
  await connection.confirmTransaction(txSig, "confirmed");
  return user;
}

async function createPair(user: Keypair, activeId: number) {
  const mintX = Keypair.generate();
  const mintY = Keypair.generate();
  for (const mint of [mintX, mintY]) {
    await createMint(connection, user, user.publicKey, null, 9, mint);
    const userToken = getAssociatedTokenAddressSync(
      mint.publicKey,
      user.publicKey,
    );
    await createAssociatedTokenAccountIdempotent(
      connection,
      user,
      mint.publicKey,
      user.publicKey,
    );
    await mintTo(
      connection,
      user,
      mint.publicKey,
      userToken,
      user,
      BigInt("1000000000000"),
    );
  }

  const initTx = await DLMM.createCustomizablePermissionlessLbPair2(
    connection,
    new BN(10),
    mintX.publicKey,
    mintY.publicKey,
    new BN(activeId),
    new BN(100),
    1,
    false,
    user.publicKey,
    null,
    null,
    ConcreteFunctionType.LimitOrder,
    null,
    { cluster: "localhost" },
  );
  await sendAndConfirmTransaction(connection, initTx, [user]);

  const [pairAddress] = deriveCustomizablePermissionlessLbPair(
    mintX.publicKey,
    mintY.publicKey,
    programId,
  );
  return pairAddress;
}

async function deposit(
  dlmm: DLMM,
  user: Keypair,
  minBinId: number,
  maxBinId: number,
  totalXAmount: BN,
  totalYAmount: BN,
  singleSidedX: boolean,
) {
  const position = Keypair.generate();
  const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
    positionPubKey: position.publicKey,
    totalXAmount,
    totalYAmount,
    strategy: {
      minBinId,
      maxBinId,
      strategyType: StrategyType.BidAsk,
      singleSidedX,
    },
    user: user.publicKey,
    slippage: 1,
  });
  return {
    simulate: () => connection.simulateTransaction(tx, [user, position]),
    send: () => sendAndConfirmTransaction(connection, tx, [user, position]),
  };
}

async function expectInvalidMinimumLiquidity(
  rejected: Awaited<ReturnType<typeof deposit>>,
) {
  const result = await rejected.simulate();
  expect(JSON.stringify(result.value.err)).toContain(
    `"Custom":${INVALID_MINIMUM_LIQUIDITY}`,
  );
}

describe("findBinsBelowMinimumLiquidity", () => {
  it("does not flag 1 Y in an empty bin or a bin with both amounts zero", () => {
    expect(
      findBinsBelowMinimumLiquidity(
        [
          { binId: 5, amountX: new BN(0), amountY: new BN(1) },
          { binId: 6, amountX: new BN(0), amountY: new BN(0) },
        ],
        unitPair,
        unitClock,
      ),
    ).toHaveLength(0);
  });

  it("flags a tiny X deposit at a low price", () => {
    const amounts = [
      { binId: -6900, amountX: new BN(1_000_000), amountY: new BN(0) },
    ];
    expect(
      findBinsBelowMinimumLiquidity(
        amounts,
        { activeId: 0, binStep: 25 } as LbPair,
        unitClock,
      ),
    ).toHaveLength(1);
  });

  it("flags a deposit whose minted share is below the minimum", () => {
    const amounts = [{ binId: 5, amountX: new BN(0), amountY: new BN(1) }];
    const binStates = new Map<number, BinDepositState>([
      [
        5,
        {
          xAmount: new BN(0),
          yAmount: new BN(100),
          supply: MINIMUM_LIQUIDITY.mul(new BN(50)),
        },
      ],
    ]);
    expect(
      findBinsBelowMinimumLiquidity(amounts, unitPair, unitClock, binStates),
    ).toHaveLength(1);
  });

  it("lets an existing position share cover the same top-up", () => {
    const amounts = [{ binId: 5, amountX: new BN(0), amountY: new BN(1) }];
    const binStates = new Map<number, BinDepositState>([
      [
        5,
        {
          xAmount: new BN(0),
          yAmount: new BN(100),
          supply: MINIMUM_LIQUIDITY.mul(new BN(50)),
          positionShare: MINIMUM_LIQUIDITY,
        },
      ],
    ]);
    expect(
      findBinsBelowMinimumLiquidity(amounts, unitPair, unitClock, binStates),
    ).toHaveLength(0);
  });

  it("agrees with the program on a strategy deposit", async () => {
    const user = await createUser();
    const dlmm = await DLMM.create(connection, await createPair(user, -6000), {
      cluster: "localhost",
    });
    const { activeId, binStep } = dlmm.lbPair;
    const minBinId = activeId + 1;
    const maxBinId = activeId + 69;

    const flaggedBins = (totalXAmount: BN) =>
      findBinsBelowMinimumLiquidity(
        toAmountsBothSideByStrategy(
          activeId,
          binStep,
          minBinId,
          maxBinId,
          totalXAmount,
          new BN(0),
          new BN(0),
          new BN(0),
          StrategyType.BidAsk,
          dlmm.tokenX.mint,
          dlmm.tokenY.mint,
          dlmm.clock,
        ),
        dlmm.lbPair,
        dlmm.clock,
      );

    expect(flaggedBins(new BN(100_000)).length).toBeGreaterThan(0);
    const rejected = await deposit(
      dlmm,
      user,
      minBinId,
      maxBinId,
      new BN(100_000),
      new BN(0),
      true,
    );
    await expectInvalidMinimumLiquidity(rejected);

    expect(flaggedBins(new BN(1_000_000))).toHaveLength(0);
    const accepted = await deposit(
      dlmm,
      user,
      minBinId,
      maxBinId,
      new BN(1_000_000),
      new BN(0),
      true,
    );
    await accepted.send();
  });

  it("counts the composition fee in the active bin", async () => {
    const user = await createUser();
    const pairAddress = await createPair(user, -6000);
    let dlmm = await DLMM.create(connection, pairAddress, {
      cluster: "localhost",
    });
    const activeId = dlmm.lbPair.activeId;

    const seedPosition = Keypair.generate();
    const seed = await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: seedPosition.publicKey,
      totalXAmount: new BN(0),
      totalYAmount: new BN(600_000_000_000),
      strategy: {
        minBinId: activeId - 5,
        maxBinId: activeId,
        strategyType: StrategyType.Spot,
      },
      user: user.publicKey,
      slippage: 1,
    });
    await sendAndConfirmTransaction(connection, seed, [user, seedPosition]);

    dlmm = await DLMM.create(connection, pairAddress, {
      cluster: "localhost",
    });
    const { bins } = await dlmm.getBinsBetweenLowerAndUpperBound(
      activeId,
      activeId,
    );
    const binStates = new Map<number, BinDepositState>([[activeId, bins[0]]]);
    expect(bins[0].xAmount.isZero()).toBe(true);
    expect(bins[0].yAmount.gt(new BN(0))).toBe(true);

    const inactivePair = {
      ...dlmm.lbPair,
      activeId: activeId + 1000,
    } as LbPair;
    const isFlagged = (amountX: BN, lbPair: LbPair) =>
      findBinsBelowMinimumLiquidity(
        [{ binId: activeId, amountX, amountY: new BN(0) }],
        lbPair,
        dlmm.clock,
        binStates,
      ).length > 0;
    const smallestAccepted = (lbPair: LbPair) => {
      let low = new BN(1);
      let high = new BN(1_000_000_000);
      while (low.lt(high)) {
        const mid = low.add(high).div(new BN(2));
        if (isFlagged(mid, lbPair)) low = mid.add(new BN(1));
        else high = mid;
      }
      return low;
    };

    const withFee = smallestAccepted(dlmm.lbPair);
    const withoutFee = smallestAccepted(inactivePair);
    expect(withFee.gt(withoutFee)).toBe(true);

    const withoutFeeThreshold = await deposit(
      dlmm,
      user,
      activeId,
      activeId,
      withoutFee,
      new BN(0),
      true,
    );
    await expectInvalidMinimumLiquidity(withoutFeeThreshold);

    const below = await deposit(
      dlmm,
      user,
      activeId,
      activeId,
      withFee.sub(new BN(1)),
      new BN(0),
      true,
    );
    await expectInvalidMinimumLiquidity(below);

    const atThreshold = await deposit(
      dlmm,
      user,
      activeId,
      activeId,
      withFee,
      new BN(0),
      true,
    );
    await atThreshold.send();
  });
});
