import {
  address,
  assertAccountsExist,
  fetchEncodedAccounts,
  type Account,
} from "@solana/kit";
import { decodeMint, type Mint } from "@solana-program/token-2022";
import babar from "babar";
import {
  calculateBidAskDistribution,
  calculateNormalDistribution,
  calculateSpotDistribution,
  toAmountsBothSideByStrategy,
  toWeightDistribution,
} from "../dlmm/helpers";
import { Clock, ClockLayout, StrategyType } from "../dlmm/types";
import {
  createMint,
  createSvmRpc,
  createToken2022Mint,
  initializeSVM,
  LOCAL_ADMIN_KEYPAIR,
} from "./helpers";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111"
);

interface Distribution {
  binId: number;
  xAmountBpsOfTotal: number;
  yAmountBpsOfTotal: number;
}

expect.extend({
  toBeCloseTo(received: number, expected: number, precision: number) {
    const pass = Math.abs(received - expected) <= precision;
    return {
      pass,
      message: () =>
        `expected ${received} to be close to ${expected} with precision ${precision}`,
    };
  },
});

// Print out distribution in console for debugging
function debugDistributionChart(distributions: Distribution[]) {
  const bars = [];
  for (const dist of distributions) {
    bars.push([dist.binId, dist.xAmountBpsOfTotal + dist.yAmountBpsOfTotal]);
  }
  console.log(babar(bars));
}

const keypair = LOCAL_ADMIN_KEYPAIR;

describe("calculate_distribution", () => {
  let mintAccount: Account<Mint> = null;
  let mintWithTransferFeeAccount: Account<Mint> = null;
  let clock: Clock;

  beforeAll(async () => {
    const svm = initializeSVM();
    const rpc = createSvmRpc(svm);
    const decimal = 6;
    // 1. Create mint
    const mint = await createMint(svm, keypair, decimal);

    // 2. Create mint with transfer fee
    const feeBasisPoint = 5000;
    const maxFee = BigInt(100_000 * 10 ** decimal);
    const mintWithTransferFee = await createToken2022Mint(
      svm,
      keypair,
      [
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: feeBasisPoint,
          maximumFee: maxFee,
        },
      ],
      decimal
    );

    const accounts = await fetchEncodedAccounts(rpc, [
      mint,
      mintWithTransferFee,
      SYSVAR_CLOCK_ADDRESS,
    ]);

    assertAccountsExist(accounts);

    mintAccount = decodeMint(accounts[0]);
    mintWithTransferFeeAccount = decodeMint(accounts[1]);
    clock = ClockLayout.decode(accounts[2].data) as Clock;
  });

  test("a normal distribution around bin 0 matches the one around any other bin", () => {
    const shape = (activeBin: number) =>
      calculateNormalDistribution(
        activeBin,
        Array.from({ length: 31 }, (_, i) => activeBin - 10 + i)
      ).map(({ xAmountBpsOfTotal, yAmountBpsOfTotal }) => [
        xAmountBpsOfTotal,
        yAmountBpsOfTotal,
      ]);
    expect(shape(0)).toEqual(shape(100));
  });

  describe("consists of only 1 bin id", () => {
    describe("when the deposit bin at the left of the active bin", () => {
      test("should return the distribution", () => {
        const binIds = [-10000];
        const activeBin = -3333;

        const distributions = calculateNormalDistribution(activeBin, binIds);

        expect(distributions.length).toBe(1);
        expect(distributions[0].binId).toBe(binIds[0]);
        expect(distributions[0].xAmountBpsOfTotal).toBe(0);
        expect(distributions[0].yAmountBpsOfTotal).toBe(10000);
      });
    });

    describe("when the deposit bin at the right of the active bin", () => {
      test("should return the distribution", () => {
        const binIds = [-2222];
        const activeBin = -3333;

        const distributions = calculateNormalDistribution(activeBin, binIds);

        expect(distributions.length).toBe(1);
        expect(distributions[0].binId).toBe(binIds[0]);
        expect(distributions[0].xAmountBpsOfTotal).toBe(10000);
        expect(distributions[0].yAmountBpsOfTotal).toBe(0);
      });
    });

    describe("when the deposit bin is the active bin", () => {
      test("should return the distribution", () => {
        const binIds = [-3333];
        const activeBin = -3333;

        const distributions = calculateNormalDistribution(activeBin, binIds);

        expect(distributions.length).toBe(1);
        expect(distributions[0].binId).toBe(binIds[0]);
        expect(distributions[0].xAmountBpsOfTotal).toBe(10000);
        expect(distributions[0].yAmountBpsOfTotal).toBe(10000);
      });
    });
  });

  describe("spot distribution", () => {
    test("should return correct distribution with equal delta", () => {
      const binIds = [1, 2, 3, 4, 5];
      const activeBin = 3;

      const distributions = calculateSpotDistribution(activeBin, binIds);

      const yNonActiveBinPct = Math.floor(10_000 / 2.5);
      const xNonActiveBinPct = Math.floor(10_000 / 2.5);

      expect(distributions[0].binId).toBe(1);
      expect(distributions[0].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[0].xAmountBpsOfTotal).toBe(0);

      expect(distributions[1].binId).toBe(2);
      expect(distributions[1].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[1].xAmountBpsOfTotal).toBe(0);

      expect(distributions[2].binId).toBe(3);
      expect(distributions[2].yAmountBpsOfTotal).toBe(
        Math.floor(yNonActiveBinPct * 0.5)
      );
      expect(distributions[2].xAmountBpsOfTotal).toBe(
        Math.floor(xNonActiveBinPct * 0.5)
      );

      expect(distributions[3].binId).toBe(4);
      expect(distributions[3].yAmountBpsOfTotal).toBe(0);
      expect(distributions[3].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      expect(distributions[4].binId).toBe(5);
      expect(distributions[4].yAmountBpsOfTotal).toBe(0);
      expect(distributions[4].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);
    });

    test("should return correct distribution with unequal delta", () => {
      const binIds = [1, 2, 3, 4, 5];
      const activeBin = 4;

      const distributions = calculateSpotDistribution(activeBin, binIds);

      const yNonActiveBinPct = Math.floor(10_000 / 3.5);
      const xNonActiveBinPct = Math.floor(10_000 / 1.5);

      expect(distributions[0].binId).toBe(1);
      expect(distributions[0].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[0].xAmountBpsOfTotal).toBe(0);

      expect(distributions[1].binId).toBe(2);
      expect(distributions[1].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[1].xAmountBpsOfTotal).toBe(0);

      expect(distributions[2].binId).toBe(3);
      expect(distributions[2].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[2].xAmountBpsOfTotal).toBe(0);

      expect(distributions[3].binId).toBe(4);
      // Precision loss added to active bin
      expect(distributions[3].yAmountBpsOfTotal).toBeCloseTo(
        Math.floor(yNonActiveBinPct * 0.5),
        1
      );
      expect(distributions[3].xAmountBpsOfTotal).toBeCloseTo(
        Math.floor(xNonActiveBinPct * 0.5),
        1
      );

      expect(distributions[4].binId).toBe(5);
      expect(distributions[4].yAmountBpsOfTotal).toBe(0);
      expect(distributions[4].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);
    });

    test("should return correct distribution with liquidity at the left side of the active bin", () => {
      const binIds = [1, 2, 3, 4, 5];
      const activeBin = 10;

      const distributions = calculateSpotDistribution(activeBin, binIds);

      const yNonActiveBinPct = Math.floor(10_000 / 5);

      expect(distributions[0].binId).toBe(1);
      expect(distributions[0].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[0].xAmountBpsOfTotal).toBe(0);

      expect(distributions[1].binId).toBe(2);
      expect(distributions[1].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[1].xAmountBpsOfTotal).toBe(0);

      expect(distributions[2].binId).toBe(3);
      expect(distributions[2].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[2].xAmountBpsOfTotal).toBe(0);

      expect(distributions[3].binId).toBe(4);
      expect(distributions[3].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[3].xAmountBpsOfTotal).toBe(0);

      expect(distributions[4].binId).toBe(5);
      expect(distributions[4].yAmountBpsOfTotal).toBe(
        yNonActiveBinPct
      );
      expect(distributions[4].xAmountBpsOfTotal).toBe(0);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(0);
      expect(yTokenTotalBps).toBe(10_000);
    });

    test("should return correct distribution with liquidity at the right side of the active bin", () => {
      const binIds = [5, 6, 7, 8, 9];
      const activeBin = 1;

      const distributions = calculateSpotDistribution(activeBin, binIds);

      const xNonActiveBinPct = Math.floor(10_000 / 5);

      expect(distributions[0].binId).toBe(5);
      expect(distributions[0].yAmountBpsOfTotal).toBe(0);
      expect(distributions[0].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      expect(distributions[1].binId).toBe(6);
      expect(distributions[1].yAmountBpsOfTotal).toBe(0);
      expect(distributions[1].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      expect(distributions[2].binId).toBe(7);
      expect(distributions[2].yAmountBpsOfTotal).toBe(0);
      expect(distributions[2].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      expect(distributions[3].binId).toBe(8);
      expect(distributions[3].yAmountBpsOfTotal).toBe(0);
      expect(distributions[3].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      expect(distributions[4].binId).toBe(9);
      expect(distributions[4].yAmountBpsOfTotal).toBe(0);
      expect(distributions[4].xAmountBpsOfTotal).toBe(
        xNonActiveBinPct
      );

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(0);
    });
  });

  describe("curve distribution", () => {
    // Assert correct distribution when liquidity is surrounding the active bin
    function assertDistributionAroundActiveBin(
      activeBin: number,
      distributions: Distribution[]
    ) {
      let beforeXBps: number = undefined;
      let beforeYBps: number = undefined;

      for (const dist of distributions) {
        const { binId, xAmountBpsOfTotal, yAmountBpsOfTotal } = dist;
        if (binId < activeBin) {
          expect(xAmountBpsOfTotal === 0).toBeTruthy();
          expect(yAmountBpsOfTotal === 0).toBeFalsy();
          if (beforeYBps != undefined) {
            // The bps should be increasing
            expect(beforeYBps < yAmountBpsOfTotal).toBeTruthy();
          }
          beforeYBps = yAmountBpsOfTotal;
        } else if (binId == activeBin) {
          expect(xAmountBpsOfTotal === 0).toBeFalsy();
          expect(yAmountBpsOfTotal === 0).toBeFalsy();
        } else {
          expect(xAmountBpsOfTotal === 0).toBeFalsy();
          expect(yAmountBpsOfTotal === 0).toBeTruthy();
          if (beforeXBps != undefined) {
            // The bps should be decreasing
            expect(beforeXBps > xAmountBpsOfTotal).toBeTruthy();
          }
          beforeXBps = xAmountBpsOfTotal;
        }
      }
    }

    test("should return correct distribution with liquidity concentrated around right side of the active bin", () => {
      const binIds = [
        5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513, 5514, 5515, 5516,
        5517, 5518, 5519, 5520, 5521,
      ];
      const activeBin = 5518;

      const distributions = calculateNormalDistribution(activeBin, binIds);

      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity concentrated around left side of the active bin", () => {
      const binIds = [
        5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513, 5514, 5515, 5516,
        5517, 5518, 5519, 5520, 5521,
      ];
      const activeBin = 5508;

      const distributions = calculateNormalDistribution(activeBin, binIds);

      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity concentrated around the active bin", () => {
      const binIds = [
        5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513, 5514, 5515, 5516,
        5517, 5518, 5519, 5520, 5521,
      ];
      const activeBin = 5513;

      const distributions = calculateNormalDistribution(activeBin, binIds);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity to far right of the active bin", () => {
      const binIds = [5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513];
      const activeBin = 3000;

      const distributions = calculateNormalDistribution(activeBin, binIds);
      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(0);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity to far left of the active bin", () => {
      const binIds = [5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513];
      const activeBin = 8000;

      const distributions = calculateNormalDistribution(activeBin, binIds);
      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(0);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });
  });

  describe("bid ask distribution", () => {
    // Assert correct distribution when liquidity is surrounding the active bin
    function assertDistributionAroundActiveBin(
      activeBin: number,
      distributions: Distribution[]
    ) {
      let beforeXBps: number = undefined;
      let beforeYBps: number = undefined;

      for (const dist of distributions) {
        const { binId, xAmountBpsOfTotal, yAmountBpsOfTotal } = dist;
        if (binId < activeBin) {
          expect(xAmountBpsOfTotal === 0).toBeTruthy();
          expect(yAmountBpsOfTotal === 0).toBeFalsy();
          if (beforeYBps != undefined) {
            // The bps should be decreasing
            expect(beforeYBps > yAmountBpsOfTotal).toBeTruthy();
          }
          beforeYBps = yAmountBpsOfTotal;
        } else if (binId == activeBin) {
          expect(xAmountBpsOfTotal === 0).toBeFalsy();
          expect(yAmountBpsOfTotal === 0).toBeFalsy();
        } else {
          expect(xAmountBpsOfTotal === 0).toBeFalsy();
          expect(yAmountBpsOfTotal === 0).toBeTruthy();
          if (beforeXBps != undefined) {
            // The bps should be increasing
            expect(beforeXBps < xAmountBpsOfTotal).toBeTruthy();
          }
          beforeXBps = xAmountBpsOfTotal;
        }
      }
    }

    test("should return correct distribution with liquidity concentrated around right side of the active bin", () => {
      const binIds = [
        5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513, 5514, 5515, 5516,
        5517, 5518, 5519, 5520, 5521,
      ];
      const activeBin = 5518;

      const distributions = calculateBidAskDistribution(activeBin, binIds);

      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity concentrated around left side of the active bin", () => {
      const binIds = [
        5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513, 5514, 5515, 5516,
        5517, 5518, 5519, 5520, 5521,
      ];
      const activeBin = 5508;

      const distributions = calculateBidAskDistribution(activeBin, binIds);

      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity concentrated around the active bin", () => {
      const binIds = [
        5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513, 5514, 5515, 5516,
        5517, 5518, 5519, 5520, 5521,
      ];
      const activeBin = 5513;

      const distributions = calculateBidAskDistribution(activeBin, binIds);

      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity to far right of the active bin", () => {
      const binIds = [5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513];
      const activeBin = 3000;

      const distributions = calculateBidAskDistribution(activeBin, binIds);
      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(10_000);
      expect(yTokenTotalBps).toBe(0);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("should return correct distribution with liquidity to far left of the active bin", () => {
      const binIds = [5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512, 5513];
      const activeBin = 8000;

      const distributions = calculateBidAskDistribution(activeBin, binIds);
      expect(distributions.length).toBe(binIds.length);

      const xTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.xAmountBpsOfTotal,
        0
      );
      const yTokenTotalBps = distributions.reduce(
        (acc, d) => acc + d.yAmountBpsOfTotal,
        0
      );

      expect(xTokenTotalBps).toBe(0);
      expect(yTokenTotalBps).toBe(10_000);

      debugDistributionChart(distributions);
      assertDistributionAroundActiveBin(activeBin, distributions);
    });

    test("to weight distribution", () => {
      const binIds = [
        -3563, -3562, -3561, -3560, -3559, -3558, -3557, -3556, -3555,
      ];
      const activeBin = -3556;

      const distributions = calculateSpotDistribution(activeBin, binIds);

      let weightDistribution = toWeightDistribution(
        1000000000n,
        57000000n,
        distributions,
        8
      );
      console.log(weightDistribution);
      const bars = [];
      for (const dist of weightDistribution) {
        bars.push([dist.binId, dist.weight]);
      }
      console.log(babar(bars));
    });

    test("to amount both side by strategy", () => {
      let activeId = 45;
      let minBinId = 20;
      let maxBinId = 70;
      let binStep = 10;
      let amount = 10000n;

      // 1. Without transfer fee
      let amountInBins = toAmountsBothSideByStrategy(
        activeId,
        binStep,
        minBinId,
        maxBinId,
        amount,
        amount,
        0n,
        0n,
        StrategyType.Spot,
        mintAccount,
        mintAccount,
        clock
      );

      let totalAmountX = amountInBins.reduce((total, { amountX }) => {
        return total + amountX;
      }, 0n);

      let totalAmountY = amountInBins.reduce((total, { amountY }) => {
        return total + amountY;
      }, 0n);

      // Precision loss
      let diff = amount - totalAmountX;
      expect(diff < 30n).toBeTruthy();

      diff = amount - totalAmountY;
      expect(diff < 30n).toBeTruthy();

      // 2. With transfer fee
      amountInBins = toAmountsBothSideByStrategy(
        activeId,
        binStep,
        minBinId,
        maxBinId,
        amount,
        amount,
        0n,
        0n,
        StrategyType.Spot,
        mintWithTransferFeeAccount,
        mintAccount,
        clock
      );

      totalAmountX = amountInBins.reduce((total, { amountX }) => {
        return total + amountX;
      }, 0n);

      totalAmountY = amountInBins.reduce((total, { amountY }) => {
        return total + amountY;
      }, 0n);

      expect(totalAmountX < amount / 2n).toBeTruthy();

      diff = amount - totalAmountY;
      expect(diff < 30n).toBeTruthy();
    });
  });
});
