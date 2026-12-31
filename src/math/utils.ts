import { BASIS_POINT_MAX } from "../constants";

export enum Rounding {
  Up,
  Down,
}

export function wrappingSubU128(a: bigint, b: bigint): bigint {
  const modulus = 1n << 128n;
  return (((a - b) % modulus) + modulus) % modulus;
}

export function mulShr(
  x: bigint,
  y: bigint,
  offset: number,
  rounding: Rounding,
) {
  const denominator = 1n << BigInt(offset);
  return mulDiv(x, y, denominator, rounding);
}

export function shlDiv(
  x: bigint,
  y: bigint,
  offset: number,
  rounding: Rounding,
) {
  const scale = 1n << BigInt(offset);
  return mulDiv(x, scale, y, rounding);
}

export function mulDiv(
  x: bigint,
  y: bigint,
  denominator: bigint,
  rounding: Rounding,
) {
  const div = (x * y) / denominator;
  const mod = (x * y) % denominator;

  if (rounding == Rounding.Up && mod !== 0n) {
    return div + 1n;
  }
  return div;
}

export function computeBaseFactorFromFeeBps(binStep: number, feeBps: number) {
  const U16_MAX = 65535;
  const computedBaseFactor = (feeBps * BASIS_POINT_MAX) / binStep;

  if (computedBaseFactor > U16_MAX) {
    let truncatedBaseFactor = computedBaseFactor;
    let base_power_factor = 0;
    while (truncatedBaseFactor > U16_MAX) {
      const remainder = truncatedBaseFactor % 10;
      if (remainder == 0) {
        base_power_factor += 1;
        truncatedBaseFactor /= 10;
      } else {
        throw "have decimals";
      }
    }

    return [truncatedBaseFactor, base_power_factor];
  } else {
    // Sanity check
    const computedBaseFactorFloor = Math.floor(computedBaseFactor);
    if (computedBaseFactor != computedBaseFactorFloor) {
      if (computedBaseFactorFloor >= U16_MAX) {
        throw "base factor for the give fee bps overflow u16";
      }

      if (computedBaseFactorFloor == 0) {
        throw "base factor for the give fee bps underflow";
      }

      if (computedBaseFactor % 1 != 0) {
        throw "couldn't compute base factor for the exact fee bps";
      }
    }

    return [computedBaseFactor, 0];
  }
}
