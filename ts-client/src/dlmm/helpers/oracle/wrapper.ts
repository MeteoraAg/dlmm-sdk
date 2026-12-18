import {
  containsBytes,
  getI128Decoder,
  getU64Decoder,
  type Address,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { Oracle } from "../../types";
import Decimal from "decimal.js";
import { getPriceOfBinByBinId } from "../weight";
import { getOracleDecoder, ORACLE_DISCRIMINATOR } from "../../../generated";

/** Size in bytes of the oracle account metadata (discriminator + header fields). */
const ORACLE_METADATA_SIZE = 8 + 24;
/** Size in bytes of a single observation entry (cumulativeActiveBinId: 16 + createdAt: 8 + lastUpdatedAt: 8). */
const OBSERVATION_SIZE = 32;

/** Result of a TWAP (Time-Weighted Average Price) computation over a time range. */
export interface TwapResult<T> {
  /** The computed TWAP value (active bin ID or price depending on the query). */
  value: T;
  /** Duration in seconds over which the TWAP was computed. */
  duration: bigint;
}

/**
 * Interface for querying time-weighted average data from an on-chain DLMM oracle.
 * Provides methods to retrieve TWAP active bin IDs and prices over arbitrary time ranges.
 */
export interface IDynamicOracle {
  /** The public key of the oracle account. */
  readonly oracleAddress: Address;
  /** The on-chain oracle metadata (idx, activeSize, length). */
  readonly metadata: Oracle;
  /** The decoded observation entries. */
  readonly observations: Observation[];
  /** Returns the maximum observable duration from the earliest sample to the given timestamp. */
  getMaxDuration(currentTimestamp: bigint): bigint;
  /**
   * Computes the TWAP active bin ID between two arbitrary time points.
   * @param timePoint0 - First time boundary (order does not matter).
   * @param timePoint1 - Second time boundary (order does not matter).
   * @returns The TWAP active bin ID and duration, or null if the range is not covered by oracle data.
   */
  getActiveIdByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<bigint> | null;
  /**
   * Computes the TWAP active bin ID from the earliest available observation to the current timestamp.
   * @param currentTimestamp - The current on-chain timestamp.
   * @returns The TWAP active bin ID and duration, or null if no data is available.
   */
  getActiveId(currentTimestamp: bigint): TwapResult<bigint> | null;
  /**
   * Computes the TWAP price (as a raw Decimal) between two time points.
   * @param timePoint0 - First time boundary.
   * @param timePoint1 - Second time boundary.
   * @returns The TWAP price and duration, or null if the range is not covered.
   */
  getPriceByTime(
    timePoint0: bigint,
    timePoint1: bigint,
  ): TwapResult<Decimal> | null;
  /**
   * Computes the TWAP price adjusted for token decimals (human-readable) between two time points.
   * @param timePoint0 - First time boundary.
   * @param timePoint1 - Second time boundary.
   * @returns The UI-friendly TWAP price and duration, or null if the range is not covered.
   */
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
  let observations: Observation[] = [];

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
      let previousIndex =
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
