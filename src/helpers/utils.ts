import { type Address } from "@solana/kit";
import { LBCLMM_PROGRAM_IDS, MAX_BINS_PER_POSITION } from "../constants";
import { PositionPermission } from "../types";

export function chunks<T>(array: T[], size: number): T[][] {
  return Array.apply(0, new Array(Math.ceil(array.length / size))).map(
    (_, index) => array.slice(index * size, (index + 1) * size),
  );
}

export function range<T>(min: number, max: number, mapfn: (i: number) => T) {
  const length = max - min + 1;
  return Array.from({ length }, (_, i) => mapfn(min + i));
}

export type Cluster = "devnet" | "mainnet-beta";

export type Opt = {
  cluster?: Cluster | "localhost";
  programAddress?: Address;
  skipSolWrappingOperation?: boolean;
};

export function getProgramAddress(opt?: Opt) {
  const cluster = opt?.cluster || "mainnet-beta";

  return opt?.programAddress ?? LBCLMM_PROGRAM_IDS[cluster];
}

/** The number of bins in a range, both ends included. */
export function getBinCount(minBinId: number, maxBinId: number) {
  return maxBinId - minBinId + 1;
}

/** The number of positions of MAX_BINS_PER_POSITION bins that cover `binCount` bins. */
export function getPositionCountByBinCount(binCount: number) {
  return Math.ceil(binCount / Number(MAX_BINS_PER_POSITION));
}

export function encodePositionPermissions(
  permissions: PositionPermission[],
): number {
  return permissions.reduce((acc, perm) => {
    return acc | (1 << perm);
  }, 0);
}
