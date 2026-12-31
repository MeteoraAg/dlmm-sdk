import {
  address,
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
  SolanaError,
} from "@solana/kit";
import Decimal from "decimal.js";
import { DLMM } from "../src/dlmm";
import { DLMMError } from "../src/errors";
import { ProgramStrategyType } from "../src";
import { LB_CLMM_PROGRAM_ADDRESS } from "../src/generated/programs/lbClmm";
import {
  getBinArraysRequiredByPositionRange2,
  deriveBinArray,
} from "../src/helpers";
import { getPriceOfBinByBinId, getQPriceFromId } from "../src/math";

describe("getBinArraysRequiredByPositionRange2", () => {
  const pair = address("So11111111111111111111111111111111111111112");
  const programId = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

  const MAX_BIN_PER_ARRAY = 70;
  const expectedIndex = (binId: number) =>
    Math.floor(binId / MAX_BIN_PER_ARRAY);

  const expectedKey = async (index: number) =>
    (await deriveBinArray(pair, BigInt(index), programId))[0];

  const indexesOf = async (from: number, to: number) =>
    (await getBinArraysRequiredByPositionRange2(pair, from, to, programId)).map(
      (r) => Number(r.index),
    );

  const keysOf = async (from: number, to: number) =>
    (await getBinArraysRequiredByPositionRange2(pair, from, to, programId)).map(
      (r) => r.key,
    );

  test("range within a single bin array returns exactly one bin array", async () => {
    const result = await getBinArraysRequiredByPositionRange2(
      pair,
      0,
      10,
      programId,
    );

    expect(result).toHaveLength(1);
    expect(Number(result[0].index)).toBe(expectedIndex(0));
    expect(result[0].key).toBe(await expectedKey(expectedIndex(0)));
  });

  test("single bin (from == to) returns one bin array", async () => {
    const result = await getBinArraysRequiredByPositionRange2(
      pair,
      5,
      5,
      programId,
    );

    expect(result).toHaveLength(1);
    expect(Number(result[0].index)).toBe(expectedIndex(5));
    expect(result[0].key).toBe(await expectedKey(expectedIndex(5)));
  });

  test("range spanning multiple bin arrays returns contiguous coverage without gaps", async () => {
    expect(await indexesOf(0, 200)).toEqual([0, 1, 2]);
    expect(await keysOf(0, 200)).toEqual([
      await expectedKey(0),
      await expectedKey(1),
      await expectedKey(2),
    ]);
  });

  test("result is symmetric regardless of from/to order", async () => {
    const forward = await getBinArraysRequiredByPositionRange2(
      pair,
      0,
      200,
      programId,
    );
    const reversed = await getBinArraysRequiredByPositionRange2(
      pair,
      200,
      0,
      programId,
    );

    expect(reversed.map((r) => Number(r.index))).toEqual(
      forward.map((r) => Number(r.index)),
    );
    expect(reversed.map((r) => r.key)).toEqual(forward.map((r) => r.key));
  });

  test("bin ids on bin array boundaries map to the correct bin arrays", async () => {
    expect(await indexesOf(69, 70)).toEqual([0, 1]);
    expect(await indexesOf(70, 139)).toEqual([1]);
  });

  test("negative bin ids derive the correct (floored) bin array indexes", async () => {
    expect(await indexesOf(-100, -1)).toEqual([-2, -1]);
    expect(await keysOf(-100, -1)).toEqual([
      await expectedKey(-2),
      await expectedKey(-1),
    ]);
  });
});

describe("getBinIdFromPrice", () => {
  const binIds = [-5000, -1234, -70, -1, 0, 1, 69, 70, 1234, 5000];

  test.each([1, 10, 25, 100, 250])(
    "returns the bin id for the exact price of the bin at bin step %i",
    (binStep) => {
      for (const id of binIds) {
        const price = getPriceOfBinByBinId(id, binStep);
        expect(DLMM.getBinIdFromPrice(price, binStep, true)).toBe(id);
        expect(DLMM.getBinIdFromPrice(price, binStep, false)).toBe(id);
      }

      // the Q64 price is only exact enough near price 1
      for (const id of binIds.filter((id) => Math.abs(id) <= 70)) {
        const qPrice = new Decimal(getQPriceFromId(id, binStep).toString()).div(
          new Decimal(2).pow(64),
        );
        expect(DLMM.getBinIdFromPrice(qPrice, binStep, true)).toBe(id);
        expect(DLMM.getBinIdFromPrice(qPrice, binStep, false)).toBe(id);
      }
    },
  );

  test("a price between two bins floors and ceils to the neighbours", () => {
    const binStep = 25;
    for (const id of binIds) {
      const between = getPriceOfBinByBinId(id, binStep)
        .add(getPriceOfBinByBinId(id + 1, binStep))
        .div(2);
      expect(DLMM.getBinIdFromPrice(between, binStep, true)).toBe(id);
      expect(DLMM.getBinIdFromPrice(between, binStep, false)).toBeCloseTo(
        id + 1,
        0,
      );
    }
  });
});

describe("DLMMError", () => {
  const customError = (code: number, index: number) =>
    new SolanaError(SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, { code, index });

  const message = {
    instructions: [
      { programAddress: address("11111111111111111111111111111111") },
      { programAddress: LB_CLMM_PROGRAM_ADDRESS },
    ],
  };

  test("decodes a numeric code", () => {
    expect(new DLMMError(6000).errorCode).toBe(6000);
  });

  test("decodes an error of a DLMM instruction", () => {
    const error = new DLMMError(customError(6000, 1), message);
    expect(error.errorCode).toBe(6000);
    expect(error.errorName).toBe(new DLMMError(6000).errorName);
  });

  test("keeps the defaults for an error of another program", () => {
    const error = new DLMMError(customError(6000, 0), message);
    expect(error.errorCode).toBe(0);
    expect(error.errorName).toBe("Something went wrong");
  });
});

describe("ProgramStrategyType", () => {
  test("names the one-sided strategies", () => {
    expect(ProgramStrategyType.SpotOneSide).toBeDefined();
    expect(ProgramStrategyType.SpotOneSide).not.toBe(
      ProgramStrategyType.SpotBalanced,
    );
  });
});
