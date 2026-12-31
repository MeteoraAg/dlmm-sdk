import { SCALE_OFFSET } from "../constants";

const MAX_EXPONENTIAL = 0x80000;

export const ONE = 1n << BigInt(SCALE_OFFSET);
const MAX = 2n ** 128n - 1n;

export function pow(base: bigint, exp: number): bigint {
  let invert = exp < 0;

  if (exp === 0) {
    return ONE;
  }

  exp = invert ? Math.abs(exp) : exp;

  if (exp >= MAX_EXPONENTIAL) {
    return 0n;
  }

  let squaredBase = base;
  let result = ONE;

  if (squaredBase >= result) {
    squaredBase = MAX / squaredBase;
    invert = !invert;
  }

  if ((exp & 0x1) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x2) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x4) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x8) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x10) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x20) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x40) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x80) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x100) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x200) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x400) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x800) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x1000) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x2000) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x4000) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x8000) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x10000) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x20000) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  squaredBase = (squaredBase * squaredBase) >> BigInt(SCALE_OFFSET);

  if ((exp & 0x40000) !== 0) {
    result = (result * squaredBase) >> BigInt(SCALE_OFFSET);
  }

  if (result === 0n) {
    return 0n;
  }

  if (invert) {
    result = MAX / result;
  }

  return result;
}
