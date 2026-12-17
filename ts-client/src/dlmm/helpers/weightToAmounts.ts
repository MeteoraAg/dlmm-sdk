import type { Account } from "@solana/kit";
import type { Mint } from "@solana-program/token-2022";
import Decimal from "decimal.js";
import { SCALE_OFFSET } from "../constants";
import { Clock } from "../types";
import { calculateTransferFeeExcludedAmount } from "./token_2022";
import { getQPriceFromId } from "./math";
import { getPriceOfBinByBinId } from "./weight";

/**
 * Distribute totalAmount to all bid side bins according to given distributions.
 * @param activeId active bin id
 * @param totalAmount total amount of token Y to be distributed
 * @param distributions weight distribution of each bin
 * @param mintY mint of token Y, get from DLMM instance
 * @param clock clock of the program, for calculating transfer fee, get from DLMM instance
 * @returns array of {binId, amount} where amount is the amount of token Y in each bin
 */
export function toAmountBidSide(
  activeId: number,
  totalAmount: bigint,
  distributions: { binId: number; weight: number }[],
  mintY: Account<Mint>,
  clock: Clock
): {
  binId: number;
  amount: bigint;
}[] {
  totalAmount = calculateTransferFeeExcludedAmount(
    totalAmount,
    mintY,
    clock.epoch
  ).amount;

  // get sum of weight
  const totalWeight = distributions.reduce(function (sum, el) {
    return el.binId > activeId ? sum : sum + BigInt(el.weight); // skip all ask side
  }, 0n);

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

/**
 * Distribute totalAmount to all ask side bins according to given distributions.
 * @param activeId active bin id
 * @param totalAmount total amount of token Y to be distributed
 * @param distributions weight distribution of each bin
 * @param mintX mint of token X, get from DLMM instance
 * @param clock clock of the program, for calculating transfer fee, get from DLMM instance
 * @returns array of {binId, amount} where amount is the amount of token X in each bin
 */
export function toAmountAskSide(
  activeId: number,
  binStep: number,
  totalAmount: bigint,
  distributions: { binId: number; weight: number }[],
  mintX: Account<Mint>,
  clock: Clock
): {
  binId: number;
  amount: bigint;
}[] {
  totalAmount = calculateTransferFeeExcludedAmount(
    totalAmount,
    mintX,
    clock.epoch
  ).amount;

  // get sum of weight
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

/**
 * Distributes the given amounts of tokens X and Y to both bid and ask side bins
 * based on the provided weight distributions.
 *
 * @param activeId - The id of the active bin.
 * @param binStep - The step interval between bin ids.
 * @param amountX - Total amount of token X to distribute.
 * @param amountY - Total amount of token Y to distribute.
 * @param amountXInActiveBin - Amount of token X already in the active bin.
 * @param amountYInActiveBin - Amount of token Y already in the active bin.
 * @param distributions - Array of bins with their respective weight distributions.
 * @param mintX - Mint information for token X. Get from DLMM instance.
 * @param mintY - Mint information for token Y. Get from DLMM instance.
 * @param clock - Clock instance. Get from DLMM instance.
 * @returns An array of objects containing binId, amountX, and amountY for each bin.
 */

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
  clock: Clock
): {
  binId: number;
  amountX: bigint;
  amountY: bigint;
}[] {
  // only bid side
  if (activeId > distributions[distributions.length - 1].binId) {
    let amounts = toAmountBidSide(
      activeId,
      amountY,
      distributions,
      mintY,
      clock
    );
    return amounts.map((bin) => {
      return {
        binId: bin.binId,
        amountX: 0n,
        amountY: bin.amount,
      };
    });
  }
  // only ask side
  if (activeId < distributions[0].binId) {
    let amounts = toAmountAskSide(
      activeId,
      binStep,
      amountX,
      distributions,
      mintX,
      clock
    );
    return amounts.map((bin) => {
      return {
        binId: bin.binId,
        amountX: bin.amount,
        amountY: 0n,
      };
    });
  }

  amountX = calculateTransferFeeExcludedAmount(
    amountX,
    mintX,
    clock.epoch
  ).amount;

  amountY = calculateTransferFeeExcludedAmount(
    amountY,
    mintY,
    clock.epoch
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
    totalWeightY === 0n
      ? maxU256
      : (amountY << (scale * 2n)) / totalWeightY;
  const kx =
    totalWeightX === 0n
      ? maxU256
      : (amountX << (scale * 2n)) / totalWeightX;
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

export function autoFillYByWeight(
  activeId: number,
  binStep: number,
  amountX: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  distributions: { binId: number; weight: number }[]
): bigint {
  const activeBins = distributions.filter((element) => {
    return element.binId === activeId;
  });

  if (activeBins.length === 1) {
    const p0 = getPriceOfBinByBinId(activeId, binStep);
    let wx0 = new Decimal(0);
    let wy0 = new Decimal(0);
    const activeBin = activeBins[0];
    if (amountXInActiveBin === 0n && amountYInActiveBin === 0n) {
      wx0 = new Decimal(activeBin.weight).div(p0.mul(new Decimal(2)));
      wy0 = new Decimal(activeBin.weight).div(new Decimal(2));
    } else {
      let amountXInActiveBinDec = new Decimal(amountXInActiveBin.toString());
      let amountYInActiveBinDec = new Decimal(amountYInActiveBin.toString());

      if (amountXInActiveBin !== 0n) {
        wx0 = new Decimal(activeBin.weight).div(
          p0.add(amountYInActiveBinDec.div(amountXInActiveBinDec))
        );
      }
      if (amountYInActiveBin !== 0n) {
        wy0 = new Decimal(activeBin.weight).div(
          new Decimal(1).add(
            p0.mul(amountXInActiveBinDec).div(amountYInActiveBinDec)
          )
        );
      }
    }

    let totalWeightX = wx0;
    let totalWeightY = wy0;
    distributions.forEach((element) => {
      if (element.binId < activeId) {
        totalWeightY = totalWeightY.add(new Decimal(element.weight));
      }
      if (element.binId > activeId) {
        const price = getPriceOfBinByBinId(element.binId, binStep);
        const weighPerPrice = new Decimal(element.weight).div(price);
        totalWeightX = totalWeightX.add(weighPerPrice);
      }
    });
    const kx = totalWeightX.isZero()
      ? new Decimal(1)
      : new Decimal(amountX.toString()).div(totalWeightX);
    const amountY = kx.mul(totalWeightY);
    return BigInt(amountY.floor().toFixed());
  } else {
    let totalWeightX = new Decimal(0);
    let totalWeightY = new Decimal(0);
    distributions.forEach((element) => {
      if (element.binId < activeId) {
        totalWeightY = totalWeightY.add(new Decimal(element.weight));
      } else {
        const price = getPriceOfBinByBinId(element.binId, binStep);
        const weighPerPrice = new Decimal(element.weight).div(price);
        totalWeightX = totalWeightX.add(weighPerPrice);
      }
    });
    const kx = totalWeightX.isZero()
      ? new Decimal(1)
      : new Decimal(amountX.toString()).div(totalWeightX);
    const amountY = kx.mul(totalWeightY);
    return BigInt(amountY.floor().toFixed());
  }
}

export function autoFillXByWeight(
  activeId: number,
  binStep: number,
  amountY: bigint,
  amountXInActiveBin: bigint,
  amountYInActiveBin: bigint,
  distributions: { binId: number; weight: number }[]
): bigint {
  const activeBins = distributions.filter((element) => {
    return element.binId === activeId;
  });

  if (activeBins.length === 1) {
    const p0 = getPriceOfBinByBinId(activeId, binStep);
    let wx0 = new Decimal(0);
    let wy0 = new Decimal(0);
    const activeBin = activeBins[0];
    if (amountXInActiveBin === 0n && amountYInActiveBin === 0n) {
      wx0 = new Decimal(activeBin.weight).div(p0.mul(new Decimal(2)));
      wy0 = new Decimal(activeBin.weight).div(new Decimal(2));
    } else {
      let amountXInActiveBinDec = new Decimal(amountXInActiveBin.toString());
      let amountYInActiveBinDec = new Decimal(amountYInActiveBin.toString());

      if (amountXInActiveBin !== 0n) {
        wx0 = new Decimal(activeBin.weight).div(
          p0.add(amountYInActiveBinDec.div(amountXInActiveBinDec))
        );
      }
      if (amountYInActiveBin !== 0n) {
        wy0 = new Decimal(activeBin.weight).div(
          new Decimal(1).add(
            p0.mul(amountXInActiveBinDec).div(amountYInActiveBinDec)
          )
        );
      }
    }

    let totalWeightX = wx0;
    let totalWeightY = wy0;
    distributions.forEach((element) => {
      if (element.binId < activeId) {
        totalWeightY = totalWeightY.add(new Decimal(element.weight));
      }
      if (element.binId > activeId) {
        const price = getPriceOfBinByBinId(element.binId, binStep);
        const weighPerPrice = new Decimal(element.weight).div(price);
        totalWeightX = totalWeightX.add(weighPerPrice);
      }
    });
    const ky = totalWeightY.isZero()
      ? new Decimal(1)
      : new Decimal(amountY.toString()).div(totalWeightY);
    const amountX = ky.mul(totalWeightX);
    return BigInt(amountX.floor().toFixed());
  } else {
    let totalWeightX = new Decimal(0);
    let totalWeightY = new Decimal(0);
    distributions.forEach((element) => {
      if (element.binId < activeId) {
        totalWeightY = totalWeightY.add(new Decimal(element.weight));
      } else {
        const price = getPriceOfBinByBinId(element.binId, binStep);
        const weighPerPrice = new Decimal(element.weight).div(price);
        totalWeightX = totalWeightX.add(weighPerPrice);
      }
    });
    const ky = totalWeightY.isZero()
      ? new Decimal(1)
      : new Decimal(amountY.toString()).div(totalWeightY);
    const amountX = ky.mul(totalWeightX);
    return BigInt(amountX.floor().toFixed());
  }
}
