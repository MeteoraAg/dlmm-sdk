import Decimal from "decimal.js";
import {
  type Address,
  containsBytes,
  getI128Decoder,
  getU64Decoder,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { getOracleDecoder, ORACLE_DISCRIMINATOR } from "../generated";
import { getPriceOfBinByBinId } from "../math/price";
import { Oracle } from "../types";

const ORACLE_METADATA_SIZE = 8 + 24;
const OBSERVATION_SIZE = 32;

/** A time-weighted average (TWAP). */
export interface TwapResult<T> {
  /** A bin ID or a price, by the query. */
  value: T;
  /** Length of the averaged period in seconds. */
  duration: bigint;
}

/** Reads time-weighted averages of the active bin and the price. Each query returns `null` when the oracle does not cover the period. */
export interface IDynamicOracle {
  readonly oracleAddress: Address;
  readonly metadata: Oracle;
  readonly observations: Observation[];
  /** Seconds between the earliest observation and `currentTimestamp`. */
  getMaxDuration(currentTimestamp: bigint): bigint;
  /** The average active bin between two timestamps, given in any order. */
  getActiveIdByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<bigint> | null;
  /** The average active bin since the earliest observation. */
  getActiveId(currentTimestamp: bigint): TwapResult<bigint> | null;
  /** The price of the average active bin, in lamports. */
  getPriceByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<Decimal> | null;
  /** The price of the average active bin, adjusted for the token decimals. */
  getUiPriceByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<Decimal> | null;
}

export class Observation {
  constructor(
    public cumulativeActiveBinId: bigint,
    public createdAt: bigint,
    public lastUpdatedAt: bigint,
  ) {}

  isInitialized(): boolean {
    return this.createdAt !== 0n && this.lastUpdatedAt !== 0n;
  }
}

export function wrapOracle(
  oracleAddress: Address,
  data: ReadonlyUint8Array,
  binStep: number,
  currentActiveBinId: number,
  baseTokenDecimals: number,
  quoteTokenDecimals: number,
) {
  if (!containsBytes(data, ORACLE_DISCRIMINATOR, 0))
    throw new Error("Invalid account discriminator");
  const oracleBaseData = data.subarray(0, ORACLE_METADATA_SIZE);
  const oracleState: Oracle = getOracleDecoder().decode(oracleBaseData);

  const observationSlice = data.subarray(ORACLE_METADATA_SIZE);
  const observations: Observation[] = [];

  for (let i = 0; i < Number(oracleState.length); i++) {
    let offset = i * OBSERVATION_SIZE;

    const cumulativeActiveBinIdSlice = observationSlice.subarray(
      offset,
      offset + 16,
    );

    const cumulativeActiveBinId = getI128Decoder().decode(
      cumulativeActiveBinIdSlice,
    );

    offset += 16;

    const createdAtSlice = observationSlice.subarray(offset, offset + 8);
    const createdAt = getU64Decoder().decode(createdAtSlice);

    offset += 8;

    const lastUpdatedAtSlice = observationSlice.subarray(offset, offset + 8);
    const lastUpdatedAt = getU64Decoder().decode(lastUpdatedAtSlice);

    observations.push(
      new Observation(cumulativeActiveBinId, createdAt, lastUpdatedAt),
    );
  }

  return new DynamicOracle(
    oracleAddress,
    oracleState,
    observations,
    binStep,
    currentActiveBinId,
    baseTokenDecimals,
    quoteTokenDecimals,
  );
}

export class DynamicOracle implements IDynamicOracle {
  constructor(
    public readonly oracleAddress: Address,
    public readonly metadata: Oracle,
    public readonly observations: Observation[],
    private binStep: number,
    private currentActiveBinId: number,
    private baseTokenDecimals: number,
    private quoteTokenDecimals: number,
  ) {}

  nextIndex(): number {
    const currentIndex = Number(this.metadata.idx);
    const nextIndex = currentIndex + 1;
    return nextIndex >= Number(this.metadata.activeSize) ? 0 : nextIndex;
  }

  getEarliestSample(): Observation {
    const earliestIndex = this.nextIndex();
    return this.observations[earliestIndex];
  }

  getLatestSample(): Observation {
    return this.observations[Number(this.metadata.idx)];
  }

  findCumulativeActiveIdByTimestamp(
    activeId: bigint,
    timestamp: bigint,
  ): bigint | null {
    const latestSample = this.getLatestSample();

    if (!latestSample.isInitialized()) {
      return null;
    }

    if (timestamp >= latestSample.lastUpdatedAt) {
      const deltaSeconds = timestamp - latestSample.lastUpdatedAt;
      const accumulatedActiveId = activeId * deltaSeconds;
      return latestSample.cumulativeActiveBinId + accumulatedActiveId;
    }

    const earliestSample = this.getEarliestSample();

    if (
      !earliestSample.isInitialized() ||
      timestamp < earliestSample.lastUpdatedAt
    ) {
      return null;
    }

    let currentIndex = Number(this.metadata.idx);

    while (true) {
      const previousIndex =
        currentIndex == 0
          ? Number(this.metadata.activeSize) - 1
          : currentIndex - 1;

      if (previousIndex == Number(this.metadata.idx)) {
        return null;
      }

      const currentSample = this.observations[currentIndex];
      const previousSample = this.observations[previousIndex];

      if (timestamp >= previousSample.lastUpdatedAt) {
        const totalWeight =
          currentSample.lastUpdatedAt - previousSample.lastUpdatedAt;
        if (totalWeight === 0n) {
          return previousSample.cumulativeActiveBinId;
        }
        const prevWeight = currentSample.lastUpdatedAt - timestamp;
        const nextWeight = timestamp - previousSample.lastUpdatedAt;
        return (
          (previousSample.cumulativeActiveBinId * prevWeight +
            currentSample.cumulativeActiveBinId * nextWeight) /
          totalWeight
        );
      }

      currentIndex = previousIndex;
    }
  }

  getActiveIdByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<bigint> | null {
    const t0 = timePoint0 < timePoint1 ? timePoint0 : timePoint1;
    const t1 = timePoint0 > timePoint1 ? timePoint0 : timePoint1;
    const duration = t1 - t0;

    if (duration === 0n) {
      return null;
    }

    const cumulativeActiveBinId0 = this.findCumulativeActiveIdByTimestamp(
      BigInt(this.currentActiveBinId),
      t0,
    );

    if (cumulativeActiveBinId0 === null) {
      return null;
    }

    const cumulativeActiveBinId1 = this.findCumulativeActiveIdByTimestamp(
      BigInt(this.currentActiveBinId),
      t1,
    );

    if (cumulativeActiveBinId1 === null) {
      return null;
    }

    return {
      value: (cumulativeActiveBinId1 - cumulativeActiveBinId0) / duration,
      duration,
    };
  }

  getActiveId(currentTimestamp: bigint): TwapResult<bigint> | null {
    const timePoint0 = this.getEarliestTimestamp();

    if (timePoint0 === null) {
      return null;
    }

    const timePoint1 = currentTimestamp;
    return this.getActiveIdByTime(timePoint0, timePoint1);
  }

  getEarliestTimestamp(): bigint | null {
    const earliestSample = this.getEarliestSample();
    return earliestSample.isInitialized() ? earliestSample.lastUpdatedAt : null;
  }

  getPriceByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<Decimal> | null {
    const result = this.getActiveIdByTime(timePoint0, timePoint1);

    if (result === null) {
      return null;
    }

    return {
      value: getPriceOfBinByBinId(Number(result.value), this.binStep),
      duration: result.duration,
    };
  }

  getUiPriceByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<Decimal> | null {
    const result = this.getPriceByTime(timePoint0, timePoint1);

    if (result === null) {
      return null;
    }

    const uiMultiplier = new Decimal(10).pow(
      this.baseTokenDecimals - this.quoteTokenDecimals,
    );
    const quoteAdjustment = new Decimal(10).pow(this.quoteTokenDecimals);

    return {
      value: result.value
        .mul(uiMultiplier)
        .mul(quoteAdjustment)
        .floor()
        .div(quoteAdjustment),
      duration: result.duration,
    };
  }

  getMaxDuration(currentTimestamp: bigint): bigint {
    const earliestTimestamp = this.getEarliestTimestamp();

    if (earliestTimestamp === null) {
      return 0n;
    }

    if (currentTimestamp <= earliestTimestamp) {
      return 0n;
    }

    return currentTimestamp - earliestTimestamp;
  }
}
