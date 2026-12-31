import Decimal from "decimal.js";
import { DEFAULT_BIN_PER_POSITION } from "../constants";
import { getPriceOfBinByBinId } from "./price";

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
