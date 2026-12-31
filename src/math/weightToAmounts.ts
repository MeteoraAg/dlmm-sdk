import Decimal from "decimal.js";
import { type Mint } from "@solana-program/token-2022";
import { type Account } from "@solana/kit";
import { SCALE_OFFSET } from "../constants";
import { calculateTransferFeeExcludedAmount } from "../helpers/token2022";
import { Clock } from "../types";
import { getPriceOfBinByBinId, getQPriceFromId } from "./price";

/** The amount of token Y in each bin at or below the active bin, after transfer fees. */
export function toAmountBidSide(
  activeId: number,
  totalAmount: bigint,
  distributions: { binId: number; weight: number }[],
  mintY: Account<Mint>,
  clock: Clock,
): {
  binId: number;
  amount: bigint;
}[] {
  totalAmount = calculateTransferFeeExcludedAmount(
    totalAmount,
    mintY,
    clock.epoch,
  ).amount;

  const totalWeight = distributions.reduce(
    (sum, el) => (el.binId > activeId ? sum : sum + BigInt(el.weight)),
    0n,
  );

  if (totalWeight === 0n) {
    throw Error("Invalid parameteres");
  }
  return distributions.map((bin) => {
    if (bin.binId > activeId) {
      return {
        binId: bin.binId,
        amount: 0n,
      };
    } else {
      return {
        binId: bin.binId,
        amount: (BigInt(bin.weight) * totalAmount) / totalWeight,
      };
    }
  });
}

/** The amount of token X in each bin at or above the active bin, after transfer fees. */
export function toAmountAskSide(
  activeId: number,
  binStep: number,
  totalAmount: bigint,
  distributions: { binId: number; weight: number }[],
  mintX: Account<Mint>,
  clock: Clock,
): {
  binId: number;
  amount: bigint;
}[] {
  totalAmount = calculateTransferFeeExcludedAmount(
    totalAmount,
    mintX,
    clock.epoch,
  ).amount;

  let totalWeight = 0n;
  const weightPerPrices = distributions.map((el) => {
    if (el.binId < activeId) {
      return 0n;
    }
    const weightPerPrice =
      (BigInt(el.weight) << (BigInt(SCALE_OFFSET) * 2n)) /
      getQPriceFromId(el.binId, binStep);
    totalWeight += weightPerPrice;
    return weightPerPrice;
  });

  if (totalWeight === 0n) {
    throw Error("Invalid parameteres");
  }

  return distributions.map((bin, i) => {
    if (bin.binId < activeId) {
      return {
        binId: bin.binId,
        amount: 0n,
      };
    } else {
      return {
        binId: bin.binId,
        amount: (totalAmount * weightPerPrices[i]) / totalWeight,
      };
    }
  });
}

/** The amounts of both tokens in each bin, after transfer fees. */
export function toAmountBothSide(
  activeId: number,
  binStep: number,
  amountX: bigint,
  amountY: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  distributions: { binId: number; weight: number }[],
  mintX: Account<Mint>,
  mintY: Account<Mint>,
  clock: Clock,
): {
  binId: number;
  amountX: bigint;
  amountY: bigint;
}[] {
  if (activeId > distributions[distributions.length - 1].binId) {
    const amounts = toAmountBidSide(
      activeId,
      amountY,
      distributions,
      mintY,
      clock,
    );
    return amounts.map((bin) => ({
      binId: bin.binId,
      amountX: 0n,
      amountY: bin.amount,
    }));
  }
  if (activeId < distributions[0].binId) {
    const amounts = toAmountAskSide(
      activeId,
      binStep,
      amountX,
      distributions,
      mintX,
      clock,
    );
    return amounts.map((bin) => ({
      binId: bin.binId,
      amountX: bin.amount,
      amountY: 0n,
    }));
  }

  amountX = calculateTransferFeeExcludedAmount(
    amountX,
    mintX,
    clock.epoch,
  ).amount;

  amountY = calculateTransferFeeExcludedAmount(
    amountY,
    mintY,
    clock.epoch,
  ).amount;

  const scale = BigInt(SCALE_OFFSET);
  const activeBin = distributions.find((element) => {
    return element.binId === activeId;
  });

  let wx0 = 0n;
  let wy0 = 0n;
  let totalWeightX = 0n;
  let totalWeightY = 0n;
  if (activeBin) {
    const activeWeight = BigInt(activeBin.weight);
    const p0 = getQPriceFromId(activeId, binStep);
    if (amountXInActiveBin === 0n && amountYInActiveBin === 0n) {
      wx0 = (activeWeight << (scale * 2n)) / (p0 * 2n);
      wy0 = (activeWeight << scale) / 2n;
    } else {
      if (amountXInActiveBin !== 0n) {
        wx0 =
          (activeWeight << (scale * 2n)) /
          (p0 + (amountYInActiveBin << scale) / amountXInActiveBin);
      }
      if (amountYInActiveBin !== 0n) {
        wy0 =
          (activeWeight << (scale * 2n)) /
          ((1n << scale) + (p0 * amountXInActiveBin) / amountYInActiveBin);
      }
    }
    totalWeightX = wx0;
    totalWeightY = wy0;
  }

  const weightPerPrices = distributions.map((element) => {
    if (element.binId < activeId) {
      totalWeightY += BigInt(element.weight) << scale;
      return 0n;
    }
    if (element.binId > activeId) {
      const weightPerPrice =
        (BigInt(element.weight) << (scale * 2n)) /
        getQPriceFromId(element.binId, binStep);
      totalWeightX += weightPerPrice;
      return weightPerPrice;
    }
    return 0n;
  });

  const maxU256 = (1n << 256n) - 1n;
  const ky =
    totalWeightY === 0n ? maxU256 : (amountY << (scale * 2n)) / totalWeightY;
  const kx =
    totalWeightX === 0n ? maxU256 : (amountX << (scale * 2n)) / totalWeightX;
  const k = kx < ky ? kx : ky;

  return distributions.map((bin, i) => {
    if (bin.binId < activeId) {
      return {
        binId: bin.binId,
        amountX: 0n,
        amountY: (k * BigInt(bin.weight)) >> scale,
      };
    }
    if (bin.binId > activeId) {
      return {
        binId: bin.binId,
        amountX: (k * weightPerPrices[i]) >> (scale * 2n),
        amountY: 0n,
      };
    }
    return {
      binId: bin.binId,
      amountX: (k * wx0) >> (scale * 2n),
      amountY: (k * wy0) >> (scale * 2n),
    };
  });
}

// A single active bin is split between the sides by what it holds
function getSideWeights(
  activeId: number,
  binStep: number,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  distributions: { binId: number; weight: number }[],
) {
  const activeBins = distributions.filter((element) => {
    return element.binId === activeId;
  });
  const splitsActiveBin = activeBins.length === 1;

  let totalWeightX = new Decimal(0);
  let totalWeightY = new Decimal(0);
  if (splitsActiveBin) {
    const p0 = getPriceOfBinByBinId(activeId, binStep);
    const activeBin = activeBins[0];
    if (amountXInActiveBin === 0n && amountYInActiveBin === 0n) {
      totalWeightX = new Decimal(activeBin.weight).div(p0.mul(new Decimal(2)));
      totalWeightY = new Decimal(activeBin.weight).div(new Decimal(2));
    } else {
      const amountXInActiveBinDec = new Decimal(amountXInActiveBin.toString());
      const amountYInActiveBinDec = new Decimal(amountYInActiveBin.toString());

      if (amountXInActiveBin !== 0n) {
        totalWeightX = new Decimal(activeBin.weight).div(
          p0.add(amountYInActiveBinDec.div(amountXInActiveBinDec)),
        );
      }
      if (amountYInActiveBin !== 0n) {
        totalWeightY = new Decimal(activeBin.weight).div(
          new Decimal(1).add(
            p0.mul(amountXInActiveBinDec).div(amountYInActiveBinDec),
          ),
        );
      }
    }
  }

  distributions.forEach((element) => {
    if (element.binId < activeId) {
      totalWeightY = totalWeightY.add(new Decimal(element.weight));
    } else if (!splitsActiveBin || element.binId > activeId) {
      const price = getPriceOfBinByBinId(element.binId, binStep);
      const weighPerPrice = new Decimal(element.weight).div(price);
      totalWeightX = totalWeightX.add(weighPerPrice);
    }
  });

  return { totalWeightX, totalWeightY };
}

export function autoFillYByWeight(
  activeId: number,
  binStep: number,
  amountX: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  distributions: { binId: number; weight: number }[],
): bigint {
  const { totalWeightX, totalWeightY } = getSideWeights(
    activeId,
    binStep,
    amountXInActiveBin,
    amountYInActiveBin,
    distributions,
  );
  const kx = totalWeightX.isZero()
    ? new Decimal(1)
    : new Decimal(amountX.toString()).div(totalWeightX);
  const amountY = kx.mul(totalWeightY);
  return BigInt(amountY.floor().toFixed());
}

export function autoFillXByWeight(
  activeId: number,
  binStep: number,
  amountY: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  distributions: { binId: number; weight: number }[],
): bigint {
  const { totalWeightX, totalWeightY } = getSideWeights(
    activeId,
    binStep,
    amountXInActiveBin,
    amountYInActiveBin,
    distributions,
  );
  const ky = totalWeightY.isZero()
    ? new Decimal(1)
    : new Decimal(amountY.toString()).div(totalWeightY);
  const amountX = ky.mul(totalWeightX);
  return BigInt(amountX.floor().toFixed());
}
