import {
  BASIS_POINT_MAX,
  DEFAULT_BIN_PER_POSITION,
  SCALE_OFFSET,
} from "../constants";
import Decimal from "decimal.js";
import { ONE, pow } from "./u64xu64_math";
import { DLMM } from "../dlmm";
import { getPriceOfBinByBinId } from "./weight";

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

export function getQPriceFromId(binId: number, binStep: number): bigint {
  return pow(getQPriceBaseFactor(binStep), binId);
}

export function getQPriceBaseFactor(binStep: number): bigint {
  const bps =
    (BigInt(binStep) << BigInt(SCALE_OFFSET)) / BigInt(BASIS_POINT_MAX);
  const base = ONE + bps;
  return base;
}

export function getC(
  amount: bigint,
  binStep: number,
  binId: number,
  baseTokenDecimal: number,
  quoteTokenDecimal: number,
  minPrice: Decimal,
  maxPrice: Decimal,
  k: number,
) {
  const currentPricePerLamport = new Decimal(1 + binStep / 10000).pow(binId);
  const currentPricePerToken = currentPricePerLamport.mul(
    new Decimal(10 ** (baseTokenDecimal - quoteTokenDecimal)),
  );
  const priceRange = maxPrice.sub(minPrice);
  const currentPriceDeltaFromMin = currentPricePerToken.sub(
    new Decimal(minPrice),
  );

  const c = new Decimal(amount.toString()).mul(
    currentPriceDeltaFromMin.div(priceRange).pow(k),
  );

  return c.floor();
}

export function distributeAmountToCompressedBinsByRatio(
  compressedBinAmount: Map<number, bigint>,
  uncompressedAmount: bigint,
  multiplier: bigint,
  binCapAmount: bigint,
) {
  const newCompressedBinAmount = new Map<number, bigint>();
  let totalCompressedAmount = 0n;

  for (const compressedAmount of compressedBinAmount.values()) {
    totalCompressedAmount = totalCompressedAmount + compressedAmount;
  }

  let totalDepositedAmount = 0n;

  for (const [binId, compressedAmount] of compressedBinAmount.entries()) {
    const depositAmount =
      (compressedAmount * uncompressedAmount) / totalCompressedAmount;

    let compressedDepositAmount = depositAmount / multiplier;

    let newCompressedAmount = compressedAmount + compressedDepositAmount;
    if (newCompressedAmount > binCapAmount) {
      compressedDepositAmount =
        compressedDepositAmount - (newCompressedAmount - binCapAmount);
      newCompressedAmount = binCapAmount;
    }
    newCompressedBinAmount.set(binId, newCompressedAmount);

    totalDepositedAmount =
      totalDepositedAmount + compressedDepositAmount * multiplier;
  }

  const loss = uncompressedAmount - totalDepositedAmount;

  return {
    newCompressedBinAmount,
    loss,
  };
}

export function getPositionCount(minBinId: number, maxBinId: number) {
  const binDelta = maxBinId - minBinId;
  const positionCount = Math.trunc(binDelta / Number(DEFAULT_BIN_PER_POSITION));
  return positionCount + 1;
}

export function findOptimumDecompressMultiplier(
  binAmount: Map<number, bigint>,
  tokenDecimal: number,
) {
  let multiplier = 10n ** BigInt(tokenDecimal);

  while (multiplier !== 0n) {
    let found = true;

    for (const [_binId, amount] of binAmount) {
      const compressedAmount = amount / multiplier;
      if (compressedAmount === 0n) {
        multiplier = multiplier / 10n;
        found = false;
        break;
      }
    }

    if (found) {
      return multiplier;
    }
  }

  throw "Couldn't find optimum multiplier";
}

export function compressBinAmount(
  binAmount: Map<number, bigint>,
  multiplier: bigint,
) {
  const compressedBinAmount = new Map<number, bigint>();

  let totalAmount = 0n;
  let compressionLoss = 0n;

  for (const [binId, amount] of binAmount) {
    totalAmount = totalAmount + amount;
    const compressedAmount = amount / multiplier;

    compressedBinAmount.set(binId, compressedAmount);
    let loss = amount - compressedAmount * multiplier;
    compressionLoss = compressionLoss + loss;
  }

  return {
    compressedBinAmount,
    compressionLoss,
  };
}

export function generateAmountForBinRange(
  amount: bigint,
  binStep: number,
  tokenXDecimal: number,
  tokenYDecimal: number,
  minBinId: number,
  maxBinId: number,
  k: number,
) {
  const toTokenMultiplier = new Decimal(10 ** (tokenXDecimal - tokenYDecimal));
  const minPrice = getPriceOfBinByBinId(minBinId, binStep).mul(
    toTokenMultiplier,
  );
  const maxPrice = getPriceOfBinByBinId(maxBinId, binStep).mul(
    toTokenMultiplier,
  );
  const binAmounts = new Map<number, bigint>();

  for (let i = minBinId; i < maxBinId; i++) {
    const binAmount = generateBinAmount(
      amount,
      binStep,
      i,
      tokenXDecimal,
      tokenYDecimal,
      minPrice,
      maxPrice,
      k,
    );

    if (binAmount === 0n) {
      throw "bin amount is zero";
    }

    binAmounts.set(i, binAmount);
  }

  return binAmounts;
}

export function generateBinAmount(
  amount: bigint,
  binStep: number,
  binId: number,
  tokenXDecimal: number,
  tokenYDecimal: number,
  minPrice: Decimal,
  maxPrice: Decimal,
  k: number,
) {
  const c1 = getC(
    amount,
    binStep,
    binId + 1,
    tokenXDecimal,
    tokenYDecimal,
    minPrice,
    maxPrice,
    k,
  );

  const c0 = getC(
    amount,
    binStep,
    binId,
    tokenXDecimal,
    tokenYDecimal,
    minPrice,
    maxPrice,
    k,
  );

  return BigInt(c1.sub(c0).floor().toFixed());
}
