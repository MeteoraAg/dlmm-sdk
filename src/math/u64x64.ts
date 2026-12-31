import { SCALE_OFFSET } from "../constants";

const MAX_EXPONENTIAL = 0x80000;

export const ONE = 1n << BigInt(SCALE_OFFSET);
const MAX = 2n ** 128n - 1n;

export function pow(base: bigint, exp: number): bigint {
  let invert = exp < 0;

  if (exp === 0) {
    return ONE;
  }

  exp = Math.abs(exp);

  if (exp >= MAX_EXPONENTIAL) {
    return 0n;
  }

  let squaredBase = base;
  let result = ONE;

  if (squaredBase >= result) {
    squaredBase = MAX / squaredBase;
    invert = !invert;
  }

  for (let bit = 1; bit < MAX_EXPONENTIAL; bit <<= 1) {
    if ((exp & bit) !== 0) {
      result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
    }
    squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  if (result === 0n) {
    return 0n;
  }

  if (invert) {
    result = MAX / result;
  }

  return result;
}
