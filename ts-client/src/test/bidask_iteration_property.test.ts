import Decimal from "decimal.js";
import { MAX_BIN_ID_PER_BIN_STEP, U64_MAX } from "../dlmm/constants";
import { findBaseDeltaX } from "../dlmm/helpers/rebalance/liquidity_strategy/bidAsk";
import { getAmountInBinsAskSide } from "../dlmm/helpers/rebalance/rebalancePosition";

// Sample of on-chain preset bin steps (the program's PRESET_BIN_STEP; not exposed in the TS SDK).
const BIN_STEPS = [1, 2, 4, 5, 8, 10, 15, 20, 25, 50, 60, 100];

function supportedBound(binStep: number): number {
  return Math.trunc(MAX_BIN_ID_PER_BIN_STEP / binStep);
}

function randInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function randAmount(min: bigint, max: bigint): bigint {
  const span = new Decimal((max - min + 1n).toString());
  const offset = span.mul(Decimal.random()).floor();
  return min + BigInt(offset.toFixed(0));
}

interface Case {
  amountX: bigint;
  minDeltaId: number;
  maxDeltaId: number;
  binStep: number;
  activeId: number;
}

// Mirrors the first iteration of the while loop in findX0AndDeltaX
// (src/dlmm/helpers/rebalance/liquidity_strategy/bidAsk.ts:189).
function checkCase(c: Case): string | null {
  const amountX = c.amountX;
  const minDeltaId = c.minDeltaId;
  const maxDeltaId = c.maxDeltaId;
  const binStep = c.binStep;
  const activeId = c.activeId;

  const baseDeltaX = findBaseDeltaX(
    amountX,
    minDeltaId,
    maxDeltaId,
    binStep,
    activeId,
  );
  // No representable slope -> nothing deposited on the first iteration.
  if (baseDeltaX <= 0n) return null;

  const x0 = BigInt(-minDeltaId + 1) * baseDeltaX;

  const amountInBins = getAmountInBinsAskSide(
    activeId,
    binStep,
    minDeltaId,
    maxDeltaId,
    baseDeltaX,
    x0,
  );

  const totalAmountX = amountInBins.reduce(
    (acc, { amountX }) => acc + amountX,
    0n,
  );

  if (totalAmountX > amountX) {
    return (
      `totalAmountX > amountX\n` +
      `  binStep=${c.binStep} activeId=${c.activeId} ` +
      `minDeltaId=${c.minDeltaId} maxDeltaId=${c.maxDeltaId}\n` +
      `  amountX     =${amountX.toString()}\n` +
      `  baseDeltaX  =${baseDeltaX.toString()}\n` +
      `  x0          =${x0.toString()}\n` +
      `  totalAmountX=${totalAmountX.toString()}\n` +
      `  overBy      =${(totalAmountX - amountX).toString()}`
    );
  }
  return null;
}

function randomCase(): Case {
  const binStep = BIN_STEPS[randInt(0, BIN_STEPS.length - 1)];
  const bound = supportedBound(binStep);

  const minDeltaId = randInt(0, 20);
  const width = randInt(0, 150);
  const maxDeltaId = minDeltaId + width;

  const loActive = -bound - minDeltaId;
  const hiActive = bound - maxDeltaId;
  const activeId = randInt(loActive, hiActive);

  // Random upper bound spanning many magnitudes (10^4 .. 10^20), capped at u64::MAX,
  // so amountX is a random value above 1000 up to the max.
  const upperBound = 10n ** BigInt(randInt(4, 20));
  const maxAmount = upperBound < U64_MAX ? upperBound : U64_MAX;
  const amountX = randAmount(1000n, maxAmount);

  return { amountX, minDeltaId, maxDeltaId, binStep, activeId };
}

describe("BidAsk findBaseDeltaX first-iteration property", () => {
  it("totalAmountX <= amountX over fuzzed ask-side inputs", () => {
    // Default kept CI-friendly; crank it up with PROPTEST_ITERATIONS=200000 locally.
    const ITERATIONS = Number(process.env.PROPTEST_ITERATIONS ?? 20_000);
    let checked = 0;

    for (let i = 0; i < ITERATIONS; i++) {
      const c = randomCase();
      const failure = checkCase(c);
      if (failure) {
        throw new Error(`Property violated at iteration ${i}:\n${failure}`);
      }
      checked++;
    }

    expect(checked).toBe(ITERATIONS);
  }, 120_000);

  it("holds for known hard / regression cases", () => {
    const cases: Case[] = [
      {
        amountX: 18446744073709551615n,
        minDeltaId: 0,
        maxDeltaId: 2,
        binStep: 5,
        activeId: -50000,
      },
      {
        amountX: 18446744073709551615n,
        minDeltaId: 0,
        maxDeltaId: 0,
        binStep: 1,
        activeId: 0,
      },
      {
        amountX: 18446744073709551615n,
        minDeltaId: 1,
        maxDeltaId: 2,
        binStep: 100,
        activeId: -2900,
      },
      {
        amountX: 18446744073709551615n,
        minDeltaId: 0,
        maxDeltaId: 1,
        binStep: 10,
        activeId: 20000 - 1,
      },
      {
        amountX: 1n,
        minDeltaId: 0,
        maxDeltaId: 0,
        binStep: 1,
        activeId: 0,
      },
      {
        amountX: 3n,
        minDeltaId: 1,
        maxDeltaId: 5,
        binStep: 100,
        activeId: -2895,
      },
    ];

    for (const c of cases) {
      const failure = checkCase(c);
      expect(failure).toBeNull();
    }
  });
});
