import Decimal from "decimal.js";
import { BASIS_POINT_MAX, SCALE_OFFSET } from "../constants";
import { ONE, pow } from "./u64x64";

export function getQPriceFromId(binId: number, binStep: number): bigint {
  return pow(getQPriceBaseFactor(binStep), binId);
}

export function getQPriceBaseFactor(binStep: number): bigint {
  const bps =
    (BigInt(binStep) << BigInt(SCALE_OFFSET)) / BigInt(BASIS_POINT_MAX);
  const base = ONE + bps;
  return base;
}

export function getPriceOfBinByBinId(binId: number, binStep: number): Decimal {
  const binStepNum = new Decimal(binStep).div(new Decimal(BASIS_POINT_MAX));
  return new Decimal(1).add(new Decimal(binStepNum)).pow(new Decimal(binId));
}

/** The price of token X in token Y, in the smallest units of both tokens. */
export function getPricePerLamport(
  tokenXDecimal: number,
  tokenYDecimal: number,
  price: number,
): string {
  return new Decimal(price)
    .mul(new Decimal(10 ** (tokenYDecimal - tokenXDecimal)))
    .toString();
}

export function getBinIdFromPrice(
  price: string | number | Decimal,
  binStep: number,
  min: boolean,
): number {
  const binStepNum = new Decimal(binStep).div(new Decimal(BASIS_POINT_MAX));
  const binId = new Decimal(price)
    .log()
    .dividedBy(new Decimal(1).add(binStepNum).log());
  const nearest = binId.toDecimalPlaces(0);
  if (binId.minus(nearest).abs().lt(1e-9)) return nearest.toNumber();
  return (min ? binId.floor() : binId.ceil()).toNumber();
}
