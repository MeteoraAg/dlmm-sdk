import { LbPosition } from "../../src/types";
import { RebalancePosition } from "../../src/helpers";

export function assertEqRebalanceSimulationWithActualResult(
  rebalancePosition: RebalancePosition,
  position: LbPosition,
) {
  const [simulatedAmountX, simulatedAmountY] = rebalancePosition.totalAmounts();

  expect(position.positionData.totalXAmount.toString()).toBe(
    simulatedAmountX.toString(),
  );

  expect(position.positionData.totalYAmount.toString()).toBe(
    simulatedAmountY.toString(),
  );

  expect(position.positionData.lowerBinId).toBe(rebalancePosition.lowerBinId);

  expect(position.positionData.upperBinId).toBe(rebalancePosition.upperBinId);

  expect(rebalancePosition.rebalancePositionBinData.length).toBe(
    position.positionData.positionBinData.length,
  );

  for (let i = 0; i < position.positionData.positionBinData.length; i++) {
    const simBinData = rebalancePosition.rebalancePositionBinData[i];
    const binData = position.positionData.positionBinData[i];

    expect(simBinData.binId).toBe(binData.binId);
    expect(simBinData.amountX.toString()).toBe(binData.positionXAmount);
    expect(simBinData.amountY.toString()).toBe(binData.positionYAmount);

    expect(simBinData.claimableFeeXAmount.toString()).toBe(
      binData.positionFeeXAmount,
    );
    expect(simBinData.claimableFeeYAmount.toString()).toBe(
      binData.positionFeeYAmount,
    );
    expect(simBinData.claimableRewardAmount[0].toString()).toBe(
      binData.positionRewardAmount[0],
    );
    expect(simBinData.claimableRewardAmount[1].toString()).toBe(
      binData.positionRewardAmount[1],
    );
  }
}

export function assertionWithTolerance(
  actual: bigint,
  expected: bigint,
  tolerance: bigint,
) {
  try {
    const diff = actual - expected;
    expect((diff < 0n ? -diff : diff) <= tolerance).toBeTruthy();
  } catch (originalError) {
    const e = `E: ${originalError}. Assertion failed, actual: ${actual.toString()}, expected: ${expected.toString()}, tolerance: ${tolerance.toString()}`;
    throw new Error(e);
  }
}

export function assertionWithPercentageTolerance(
  actual: bigint,
  expected: bigint,
  tolerancePercentage: number,
) {
  const diff = actual - expected;
  const tolerance = ((diff < 0n ? -diff : diff) * 100n) / actual;
  try {
    expect(tolerance < tolerancePercentage).toBeTruthy();
  } catch (originalError) {
    const e = `E: ${originalError}. Assertion failed, actual: ${actual.toString()}, expected: ${expected.toString()}, tolerance percentage: ${tolerancePercentage}`;
    throw new Error(e);
  }
}
