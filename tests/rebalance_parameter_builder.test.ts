import babar from "babar";
import { SCALE_OFFSET } from "../src/constants";
import { getQPriceFromId } from "../src/math";
import {
  AmountIntoBin,
  RebalancePosition,
  toAmountIntoBins,
} from "../src/helpers";
import {
  buildLiquidityStrategyParameters,
  getAutoFillAmountByRebalancedPosition,
  getLiquidityStrategyParameterBuilder,
  suggestBalancedXParametersFromY,
  suggestBalancedYParametersFromX,
} from "../src/math";
import { BalancedStrategyBuilder } from "../src/helpers/rebalanceStrategy";
import { PositionData, StrategyType } from "../src/types";
import { assertionWithTolerance } from "./helper";

function assertBinDepositResult(
  activeId: number,
  minDeltaId: number,
  maxDeltaId: number,
  favorXInActiveBin: boolean,
  amountInBins: AmountIntoBin[],
  amountX: bigint,
  amountY: bigint,
  tolerance: bigint,
) {
  const minBinId = activeId + minDeltaId;
  const maxBinId = activeId + maxDeltaId;

  let totalAmountX = 0n;
  let totalAmountY = 0n;

  for (let i = 0; i < amountInBins.length; i++) {
    const { binId, amountX, amountY } = amountInBins[i];

    // 1. Check bin range
    expect(binId >= minBinId).toBeTruthy();
    expect(binId <= maxBinId).toBeTruthy();

    // 2. Check amount
    if (binId < activeId) {
      expect(amountY > 0n).toBeTruthy();
      expect(amountX === 0n).toBeTruthy();
    } else if (binId > activeId) {
      expect(amountX > 0n).toBeTruthy();
      expect(amountY === 0n).toBeTruthy();
    } else {
      if (favorXInActiveBin) {
        expect(amountX > 0n).toBeTruthy();
        expect(amountY === 0n).toBeTruthy();
      } else {
        expect(amountY > 0n).toBeTruthy();
        expect(amountX === 0n).toBeTruthy();
      }
    }

    totalAmountX = totalAmountX + amountX;
    totalAmountY = totalAmountY + amountY;
  }

  // 3. Assert total amount
  assertionWithTolerance(totalAmountX, amountX, tolerance);
  assertionWithTolerance(totalAmountY, amountY, tolerance);
}

function logLiquidityInfo(
  amountX: bigint,
  amountY: bigint,
  amountInBins: AmountIntoBin[],
  binStep: number,
) {
  const { totalAmountX, totalAmountY } = amountInBins.reduce(
    (total, { amountX, amountY }) => {
      return {
        totalAmountX: total.totalAmountX + amountX,
        totalAmountY: total.totalAmountY + amountY,
      };
    },
    { totalAmountX: 0n, totalAmountY: 0n },
  );

  console.log(
    "Total amount X",
    totalAmountX.toString(),
    "Amount X",
    amountX.toString(),
  );
  console.log(
    "Total amount Y",
    totalAmountY.toString(),
    "Amount Y",
    amountY.toString(),
  );

  const liquidities = amountInBins.map(({ amountX, amountY, binId }) => {
    const qPrice = getQPriceFromId(binId, binStep);
    return (((amountX * qPrice) >> BigInt(SCALE_OFFSET)) + amountY).toString();
  });

  console.log(babar(liquidities.map((liq, idx) => [idx, Number(liq)])));
  console.log("Liquidity distribution", JSON.stringify(liquidities));
}

describe("Rebalance liquidity parameter builder", () => {
  const activeId = 1000;
  const binStep = 10;

  describe("Balanced strategy builder", () => {
    for (const width of [70, 71]) {
      for (const favorXIfImbalance of [false, true]) {
        it(`deposits into exactly the width of a ${width} bin position, favorXIfImbalance ${favorXIfImbalance}`, () => {
          const { deposits } = new BalancedStrategyBuilder(
            activeId,
            binStep,
            {
              lowerBinId: 0,
              upperBinId: width - 1,
              totalXAmount: "0",
              totalYAmount: "0",
              feeX: 0n,
              feeY: 0n,
            } as unknown as PositionData,
            1_000_000n,
            1_000_000n,
            0,
            0,
            StrategyType.Spot,
            favorXIfImbalance,
          ).buildRebalanceStrategyParameters();

          const { minDeltaId, maxDeltaId } = deposits[0];
          expect(maxDeltaId - minDeltaId + 1).toBe(width);
        });
      }
    }

    it("claims the fee only when the fee owner is the default address or the owner", () => {
      const build = (feeOwner: string, owner: string) =>
        new BalancedStrategyBuilder(
          activeId,
          binStep,
          {
            lowerBinId: 0,
            upperBinId: 69,
            totalXAmount: "0",
            totalYAmount: "0",
            feeX: 0n,
            feeY: 0n,
            feeOwner,
            owner,
          } as unknown as PositionData,
          0n,
          0n,
          0,
          0,
          StrategyType.Spot,
        ).buildRebalanceStrategyParameters().shouldClaimFee;

      const defaultAddress = "11111111111111111111111111111111";
      const owner = "So11111111111111111111111111111111111111112";
      const other = "SysvarC1ock11111111111111111111111111111111";
      expect(build(defaultAddress, owner)).toBe(true);
      expect(build(owner, owner)).toBe(true);
      expect(build(other, owner)).toBe(false);
    });

    it("budgets the fees only when it claims them", () => {
      const defaultAddress = "11111111111111111111111111111111";
      const owner = "So11111111111111111111111111111111111111112";
      const other = "SysvarC1ock11111111111111111111111111111111";
      const build = (feeOwner: string, fee: bigint) =>
        new BalancedStrategyBuilder(
          activeId,
          binStep,
          {
            lowerBinId: 0,
            upperBinId: 69,
            totalXAmount: "1000000",
            totalYAmount: "1000000",
            feeX: fee,
            feeY: fee,
            feeOwner,
            owner,
          } as unknown as PositionData,
          0n,
          0n,
          0,
          0,
          StrategyType.Spot,
        ).buildRebalanceStrategyParameters();

      expect(build(other, 500_000n).deposits).toEqual(
        build(other, 0n).deposits,
      );
      const claimed = build(owner, 500_000n).deposits[0];
      const unclaimed = build(owner, 0n).deposits[0];
      expect(claimed.x0 > unclaimed.x0).toBe(true);
      expect(claimed.y0 > unclaimed.y0).toBe(true);
    });

    for (const strategyType of [
      StrategyType.Spot,
      StrategyType.Curve,
      StrategyType.BidAsk,
    ]) {
      for (const favorXIfImbalance of [false, true]) {
        for (const favorXInActiveBin of [false, true]) {
          it(`stays within the amounts for position widths 1 to 8, strategy ${StrategyType[strategyType]}, favorXIfImbalance ${favorXIfImbalance}, favorXInActiveBin ${favorXInActiveBin}`, () => {
            for (let width = 1; width <= 8; width++) {
              for (const [amountX, amountY] of [
                [1_000_000n, 0n],
                [0n, 1_000_000n],
                [1_000_000n, 1_000_000n],
              ]) {
                const { deposits } = new BalancedStrategyBuilder(
                  activeId,
                  binStep,
                  {
                    lowerBinId: 0,
                    upperBinId: width - 1,
                    totalXAmount: "0",
                    totalYAmount: "0",
                    feeX: 0n,
                    feeY: 0n,
                  } as unknown as PositionData,
                  amountX,
                  amountY,
                  0,
                  0,
                  strategyType,
                  favorXIfImbalance,
                  favorXInActiveBin,
                ).buildRebalanceStrategyParameters();

                const { minDeltaId, maxDeltaId, x0, y0, deltaX, deltaY } =
                  deposits[0];
                const amountInBins = toAmountIntoBins(
                  activeId,
                  minDeltaId,
                  maxDeltaId,
                  deltaX,
                  deltaY,
                  x0,
                  y0,
                  binStep,
                  favorXInActiveBin,
                );
                const totalX = amountInBins.reduce((a, b) => a + b.amountX, 0n);
                const totalY = amountInBins.reduce((a, b) => a + b.amountY, 0n);
                expect(totalX <= amountX).toBeTruthy();
                expect(totalY <= amountY).toBeTruthy();
              }
            }
          });
        }
      }
    }
  });

  describe("Balanced ask side suggestion", () => {
    for (const strategyType of [
      StrategyType.Spot,
      StrategyType.Curve,
      StrategyType.BidAsk,
    ]) {
      for (const [favorXInActiveBin, minDeltaId, maxDeltaId] of [
        [false, -5, 0],
        [true, -5, -1],
      ] as const) {
        it(`returns zero for a range without an ask bin, strategy ${StrategyType[strategyType]}, favorXInActiveBin ${favorXInActiveBin}, delta ids ${minDeltaId} to ${maxDeltaId}`, () => {
          expect(
            getLiquidityStrategyParameterBuilder(
              strategyType,
            ).suggestBalancedXParametersFromY(
              activeId,
              binStep,
              favorXInActiveBin,
              minDeltaId,
              maxDeltaId,
              1_000_000n,
            ),
          ).toEqual({ base: 0n, delta: 0n, amountX: 0n });
        });
      }
    }

    for (const strategyType of [
      StrategyType.Spot,
      StrategyType.Curve,
      StrategyType.BidAsk,
    ]) {
      for (const favorXInActiveBin of [false, true]) {
        for (const [minDeltaId, maxDeltaId] of [
          [-5, 10],
          [0, 10],
          [1, 10],
          [3, 10],
          [1, 1],
          [1, 2],
        ]) {
          it(`quotes the ask bins at the Y amount, strategy ${StrategyType[strategyType]}, favorXInActiveBin ${favorXInActiveBin}, delta ids ${minDeltaId} to ${maxDeltaId}`, () => {
            const amountY = 1_000_000n;
            const { base, delta } = getLiquidityStrategyParameterBuilder(
              strategyType,
            ).suggestBalancedXParametersFromY(
              activeId,
              binStep,
              favorXInActiveBin,
              minDeltaId,
              maxDeltaId,
              amountY,
            );

            const askStart = Math.max(minDeltaId, favorXInActiveBin ? 0 : 1);
            const askBinCount = maxDeltaId - askStart + 1;
            let quote = 0n;
            for (let m = askStart; m <= maxDeltaId; m++) {
              quote += base + delta * BigInt(m);
            }
            const diff = quote > amountY ? quote - amountY : amountY - quote;
            // delta_x is truncated, which loses less than one unit per bin and step
            expect(
              diff <= BigInt((askBinCount * (askBinCount + 1)) / 2),
            ).toBeTruthy();
          });
        }
      }
    }
  });

  for (const strategyType of [StrategyType.Curve, StrategyType.BidAsk]) {
    it(`${StrategyType[strategyType]} suggests a bid side worth the quote value`, () => {
      const quote = 1_000_000_000n;
      for (const [minDeltaId, maxDeltaId] of [
        [0, 0],
        [-1, 0],
        [-2, -1],
        [-12, -8],
        [-34, -1],
      ]) {
        const { amountY } = getLiquidityStrategyParameterBuilder(
          strategyType,
        ).suggestBalancedYParametersFromX(
          activeId,
          binStep,
          false,
          minDeltaId,
          maxDeltaId,
          quote,
        );
        expect(Number(amountY) / Number(quote)).toBeCloseTo(1, 5);
      }
    });
  }

  describe("Auto fill amount", () => {
    const binData = (binId: number, amountX: bigint, amountY: bigint) => ({
      binId,
      price: "1",
      amountX,
      amountY,
    });

    it("does not throw when the active bin is the first bin of the position", () => {
      const position = {
        lbPair: { activeId, binStep },
        rebalancePositionBinData: [
          binData(activeId, 1_000_000n, 0n),
          binData(activeId + 1, 1_000_000n, 0n),
        ],
        totalAmounts: () => [2_000_000n, 0n],
      } as unknown as RebalancePosition;

      expect(
        getAutoFillAmountByRebalancedPosition(position, StrategyType.Spot),
      ).toEqual({ amount: 0n, isBidSide: true });
    });

    it("returns zero when the position has no bin above the active bin and Y is in excess", () => {
      const position = {
        lbPair: { activeId, binStep },
        rebalancePositionBinData: [
          binData(activeId - 1, 0n, 1_000_000n),
          binData(activeId, 0n, 1_000_000n),
        ],
        totalAmounts: () => [0n, 2_000_000n],
      } as unknown as RebalancePosition;

      expect(
        getAutoFillAmountByRebalancedPosition(position, StrategyType.Spot),
      ).toEqual({ amount: 0n, isBidSide: false });
    });
  });

  describe("Spot", () => {
    it("balanced ask side parameters divide by the number of ask bins", () => {
      const builder = getLiquidityStrategyParameterBuilder(StrategyType.Spot);
      for (const [favorXInActiveBin, minDeltaId] of [
        [false, 1],
        [true, 0],
      ] as const) {
        const { base, amountX } = builder.suggestBalancedXParametersFromY(
          activeId,
          binStep,
          favorXInActiveBin,
          minDeltaId,
          10,
          1_000_000n,
        );
        const askBinCount = BigInt(10 - minDeltaId + 1);
        expect(base).toBe(1_000_000n / askBinCount);
        expect(amountX).toBeGreaterThan(0n);
      }
    });

    const builder = getLiquidityStrategyParameterBuilder(StrategyType.Spot);

    it("finds the largest x0 at a high price", { timeout: 1_000 }, () => {
      const amountX = 3_957_174_376_163n;
      const [highActiveId, highBinStep, minDeltaId, maxDeltaId] = [
        327, 400, 41, 109,
      ];
      const { base, delta } = builder.findXParameters(
        amountX,
        minDeltaId,
        maxDeltaId,
        highBinStep,
        highActiveId,
      );

      const quoteX = (x0: bigint) =>
        toAmountIntoBins(
          highActiveId,
          minDeltaId,
          maxDeltaId,
          delta,
          0n,
          x0,
          0n,
          highBinStep,
          false,
        ).reduce((total, bin) => total + bin.amountX, 0n);
      expect(quoteX(base) <= amountX).toBe(true);
      expect(quoteX(base + 1n) > amountX).toBe(true);
    });

    it("Bid side", () => {
      const amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      const maxDeltaId = -1;
      const favorXInActiveBin = true;

      const { deltaY, y0, deltaX, x0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Bid side and suggest ask side parameters", () => {
      let amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      let maxDeltaId = -1;
      const favorXInActiveBin = true;

      const { deltaY, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      maxDeltaId = maxDeltaId + (maxDeltaId - minDeltaId + 1);

      const {
        base: x0,
        delta: deltaX,
        amountX: suggestedAmountX,
      } = suggestBalancedXParametersFromY(
        y0,
        deltaY,
        minDeltaId,
        maxDeltaId,
        activeId,
        binStep,
        favorXInActiveBin,
        builder,
      );

      amountX = suggestedAmountX;

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Ask side", () => {
      const amountX = 100_000_000n;
      const amountY = 0n;
      const minDeltaId = 1;
      const maxDeltaId = 60;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Ask side and suggest bid side parameters", () => {
      const amountX = 100_000_000n;
      let amountY = 0n;
      let minDeltaId = 1;
      const maxDeltaId = 60;
      const favorXInActiveBin = false;

      const { deltaX, x0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      minDeltaId = minDeltaId - (maxDeltaId - minDeltaId + 1);

      const {
        base: y0,
        delta: deltaY,
        amountY: suggestedAmountY,
      } = suggestBalancedYParametersFromX(
        x0,
        deltaX,
        minDeltaId,
        maxDeltaId,
        activeId,
        binStep,
        favorXInActiveBin,
        builder,
      );

      amountY = suggestedAmountY;

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Bid side involve active bin", () => {
      const amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      const maxDeltaId = 0;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Ask side involve active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 0n;
      const minDeltaId = 0;
      const maxDeltaId = 60;
      const favorXInActiveBin = true;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Both side with X in active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const minDeltaId = -30;
      const maxDeltaId = 30;
      const favorXInActiveBin = true;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Both side with Y in active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const minDeltaId = -30;
      const maxDeltaId = 30;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });
  });

  describe("Curve", () => {
    it("builds a single ask bin at the active bin when X is favored", () => {
      const builder = getLiquidityStrategyParameterBuilder(StrategyType.Curve);
      const { base, delta } = builder.findXParameters(
        1_000_000n,
        0,
        0,
        binStep,
        activeId,
      );
      expect(base).toBeGreaterThan(0n);
      expect(delta).toBe(0n);

      const balanced = builder.suggestBalancedXParametersFromY(
        activeId,
        binStep,
        true,
        0,
        0,
        1_000_000n,
      );
      expect(balanced.delta).toBe(0n);
    });

    for (const [minDeltaId, maxDeltaId, amountY] of [
      [98, 100, 1n],
      [1, 69, 1_000_000_000n],
    ] as const) {
      it(`balanced ask side does not quote more than the Y amount, delta ids ${minDeltaId} to ${maxDeltaId}, amount ${amountY}`, () => {
        const { base, delta } = getLiquidityStrategyParameterBuilder(
          StrategyType.Curve,
        ).suggestBalancedXParametersFromY(
          activeId,
          binStep,
          false,
          minDeltaId,
          maxDeltaId,
          amountY,
        );

        let quote = 0n;
        for (let m = minDeltaId; m <= maxDeltaId; m++) {
          quote += base + delta * BigInt(m);
        }
        const askBinCount = BigInt(maxDeltaId - minDeltaId + 1);
        expect(quote <= amountY).toBeTruthy();
        expect(
          amountY - quote <= askBinCount * BigInt(maxDeltaId),
        ).toBeTruthy();
      });
    }

    for (const [minDeltaId, maxDeltaId, quoteValue] of [
      [-100, -99, 1_000n],
      [-69, 0, 1_000_003n],
    ] as const) {
      it(`balanced bid side does not take more than the quote value, delta ids ${minDeltaId} to ${maxDeltaId}, value ${quoteValue}`, () => {
        const { amountY } = getLiquidityStrategyParameterBuilder(
          StrategyType.Curve,
        ).suggestBalancedYParametersFromX(
          activeId,
          binStep,
          false,
          minDeltaId,
          maxDeltaId,
          quoteValue,
        );

        const bidBinCount = BigInt(maxDeltaId - minDeltaId + 1);
        expect(amountY <= quoteValue).toBeTruthy();
        expect(quoteValue - amountY < bidBinCount).toBeTruthy();
      });
    }

    const builder = getLiquidityStrategyParameterBuilder(StrategyType.Curve);

    it("deposits the whole Y amount over any bid range", () => {
      const amountY = 1_000_000_000n;
      for (const [minDeltaId, maxDeltaId] of [
        [0, 0],
        [-48, -48],
        [-3, -1],
        [-60, -50],
        [-34, 0],
      ]) {
        const { base, delta } = builder.findYParameters(
          amountY,
          minDeltaId,
          maxDeltaId,
          activeId,
        );
        const total = toAmountIntoBins(
          activeId,
          minDeltaId,
          maxDeltaId,
          0n,
          delta,
          0n,
          base,
          binStep,
          false,
        ).reduce((sum, bin) => sum + bin.amountY, 0n);
        expect(total <= amountY).toBe(true);
        expect(amountY - total <= 1_000n).toBe(true);
      }
    });

    it("Bid side", () => {
      const amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      const maxDeltaId = -1;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Bid side and suggest ask side parameters", () => {
      let amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      let maxDeltaId = -1;
      const favorXInActiveBin = true;

      const { deltaY, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      maxDeltaId = maxDeltaId + (maxDeltaId - minDeltaId + 1);

      const {
        base: x0,
        delta: deltaX,
        amountX: suggestedAmountX,
      } = suggestBalancedXParametersFromY(
        y0,
        deltaY,
        minDeltaId,
        maxDeltaId,
        activeId,
        binStep,
        favorXInActiveBin,
        builder,
      );

      amountX = suggestedAmountX;

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        // the last ask bin of the Curve is zero
        amountInBins.slice(0, -1),
        amountX,
        amountY,
        50n,
      );
    });

    it("Ask side", () => {
      const amountX = 100_000_000n;
      const amountY = 0n;
      const minDeltaId = 1;
      const maxDeltaId = 60;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Ask side and suggest bid side parameters", () => {
      const amountX = 100_000_000n;
      let amountY = 0n;
      let minDeltaId = 1;
      const maxDeltaId = 60;
      const favorXInActiveBin = false;

      const { deltaX, x0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      minDeltaId = minDeltaId - (maxDeltaId - minDeltaId + 1);

      const {
        base: y0,
        delta: deltaY,
        amountY: suggestedAmountY,
      } = suggestBalancedYParametersFromX(
        x0,
        deltaX,
        minDeltaId,
        maxDeltaId,
        activeId,
        binStep,
        favorXInActiveBin,
        builder,
      );

      amountY = suggestedAmountY;

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Bid side involve active bin", () => {
      const amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      const maxDeltaId = 0;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Ask side involve active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 0n;
      const minDeltaId = 0;
      const maxDeltaId = 60;
      const favorXInActiveBin = true;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Both side with X in active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const minDeltaId = -30;
      const maxDeltaId = 30;
      const favorXInActiveBin = true;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });

    it("Both side with Y in active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const minDeltaId = -30;
      const maxDeltaId = 30;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        50n,
      );
    });
  });

  describe("BidAsk", () => {
    const builder = getLiquidityStrategyParameterBuilder(StrategyType.BidAsk);

    it("Bid side", () => {
      const amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      const maxDeltaId = -1;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        2000n,
      );
    });

    it("Bid side far away from active bin", () => {
      const amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -1200;
      const maxDeltaId = -1000;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        20_000n,
      );
    });

    it("Bid side suggest ask side parameters", () => {
      let amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      let maxDeltaId = -1;
      const favorXInActiveBin = true;

      const { deltaY, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      maxDeltaId = maxDeltaId + (maxDeltaId - minDeltaId + 1);

      const {
        delta: deltaX,
        base: x0,
        amountX: suggestedAmountX,
      } = suggestBalancedXParametersFromY(
        y0,
        deltaY,
        minDeltaId,
        maxDeltaId,
        activeId,
        binStep,
        favorXInActiveBin,
        builder,
      );

      amountX = suggestedAmountX;

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        2000n,
      );
    });

    it("Ask side", () => {
      const amountX = 100_000_000n;
      const amountY = 0n;
      const minDeltaId = 1;
      const maxDeltaId = 60;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        1000n,
      );
    });

    it("Ask side far away from active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 0n;
      const minDeltaId = 1000;
      const maxDeltaId = 1200;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        20_000n,
      );
    });

    it("Ask side suggest bid side parameters", () => {
      const amountX = 100_000_000n;
      let amountY = 0n;
      let minDeltaId = 1;
      const maxDeltaId = 60;
      const favorXInActiveBin = false;

      const { deltaX, x0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      minDeltaId = minDeltaId - (maxDeltaId - minDeltaId + 1);

      const {
        delta: deltaY,
        base: y0,
        amountY: suggestedAmountY,
      } = suggestBalancedYParametersFromX(
        x0,
        deltaX,
        minDeltaId,
        maxDeltaId,
        activeId,
        binStep,
        favorXInActiveBin,
        builder,
      );

      amountY = suggestedAmountY;

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        1000n,
      );
    });

    it("Bid side involve active bin", () => {
      const amountX = 0n;
      const amountY = 100_000_000n;
      const minDeltaId = -60;
      const maxDeltaId = 0;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        2000n,
      );
    });

    it("Ask side involve active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 0n;
      const minDeltaId = 0;
      const maxDeltaId = 60;
      const favorXInActiveBin = true;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        1000n,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);
    });

    it("Both side with X in active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const minDeltaId = -30;
      const maxDeltaId = 30;
      const favorXInActiveBin = true;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        1000n,
      );
    });

    it("Both side with Y in active bin", () => {
      const amountX = 100_000_000n;
      const amountY = 100_000_000n;
      const minDeltaId = -30;
      const maxDeltaId = 30;
      const favorXInActiveBin = false;

      const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        minDeltaId,
        maxDeltaId,
        binStep,
        favorXInActiveBin,
        activeId,
        builder,
      );

      const amountInBins = toAmountIntoBins(
        activeId,
        minDeltaId,
        maxDeltaId,
        deltaX,
        deltaY,
        x0,
        y0,
        binStep,
        favorXInActiveBin,
      );

      logLiquidityInfo(amountX, amountY, amountInBins, binStep);

      assertBinDepositResult(
        activeId,
        minDeltaId,
        maxDeltaId,
        favorXInActiveBin,
        amountInBins,
        amountX,
        amountY,
        1000n,
      );
    });
  });
});
