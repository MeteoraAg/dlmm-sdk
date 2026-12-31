import {
  type Address,
  type Base58EncodedBytes,
  getBase58Decoder,
  type GetProgramAccountsMemcmpFilter,
  getU16Encoder,
  getU8Encoder,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { getAccountDiscriminator } from "./accounts";

const base58Decoder = getBase58Decoder();

function memcmpFilter(
  bytes: Base58EncodedBytes,
  offset: bigint,
): GetProgramAccountsMemcmpFilter {
  return { memcmp: { bytes, encoding: "base58", offset } };
}

function toBase58(data: ReadonlyUint8Array) {
  return base58Decoder.decode(data) as Base58EncodedBytes;
}

export const presetParameter2BinStepFilter = (
  binStep: number,
): GetProgramAccountsMemcmpFilter =>
  memcmpFilter(toBase58(getU16Encoder().encode(binStep)), 8n);

export const presetParameter2BaseFactorFilter = (
  baseFactor: number,
): GetProgramAccountsMemcmpFilter =>
  memcmpFilter(toBase58(getU16Encoder().encode(baseFactor)), 8n + 2n);

export const presetParameter2BaseFeePowerFactor = (
  baseFeePowerFactor: number,
): GetProgramAccountsMemcmpFilter =>
  memcmpFilter(toBase58(getU8Encoder().encode(baseFeePowerFactor)), 8n + 22n);

export const binArrayLbPairFilter = (
  lbPair: Address,
): GetProgramAccountsMemcmpFilter => memcmpFilter(lbPair, 8n + 16n);

export const positionOwnerFilter = (
  owner: Address,
): GetProgramAccountsMemcmpFilter => memcmpFilter(owner, 8n + 32n);

export const positionLbPairFilter = (
  lbPair: Address,
): GetProgramAccountsMemcmpFilter => memcmpFilter(lbPair, 8n);

export const positionV2Filter = (): GetProgramAccountsMemcmpFilter =>
  memcmpFilter(toBase58(getAccountDiscriminator("positionV2")), 0n);

export const limitOrderFilter = (): GetProgramAccountsMemcmpFilter =>
  memcmpFilter(toBase58(getAccountDiscriminator("limitOrder")), 0n);

export const limitOrderOwnerFilter = (
  owner: Address,
): GetProgramAccountsMemcmpFilter => memcmpFilter(owner, 8n + 32n);

export const limitOrderLbPairFilter = (
  lbPair: Address,
): GetProgramAccountsMemcmpFilter => memcmpFilter(lbPair, 8n);
