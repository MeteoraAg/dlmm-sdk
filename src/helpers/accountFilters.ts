import {
  type Address,
  type Base58EncodedBytes,
  getBase58Decoder,
  type GetProgramAccountsMemcmpFilter,
  getU16Encoder,
  getU8Encoder,
} from "@solana/kit";
import { getAccountDiscriminator } from "./accounts";

const base58Decoder = getBase58Decoder();

export const presetParameter2BinStepFilter = (
  binStep: number,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: base58Decoder.decode(
        getU16Encoder().encode(binStep),
      ) as Base58EncodedBytes,
      encoding: "base58",
      offset: 8n,
    },
  };
};

export const presetParameter2BaseFactorFilter = (
  baseFactor: number,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: base58Decoder.decode(
        getU16Encoder().encode(baseFactor),
      ) as Base58EncodedBytes,
      encoding: "base58",
      offset: 8n + 2n,
    },
  };
};

export const presetParameter2BaseFeePowerFactor = (
  baseFeePowerFactor: number,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: base58Decoder.decode(
        getU8Encoder().encode(baseFeePowerFactor),
      ) as Base58EncodedBytes,
      encoding: "base58",
      offset: 8n + 22n,
    },
  };
};

export const binArrayLbPairFilter = (
  lbPair: Address,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: lbPair,
      encoding: "base58",
      offset: 8n + 16n,
    },
  };
};

export const positionOwnerFilter = (
  owner: Address,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: owner,
      encoding: "base58",
      offset: 8n + 32n,
    },
  };
};

export const positionLbPairFilter = (
  lbPair: Address,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: lbPair,
      encoding: "base58",
      offset: 8n,
    },
  };
};

export const positionV2Filter = (): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: base58Decoder.decode(
        getAccountDiscriminator("positionV2"),
      ) as Base58EncodedBytes,
      encoding: "base58",
      offset: 0n,
    },
  };
};

export const limitOrderFilter = (): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: base58Decoder.decode(
        getAccountDiscriminator("limitOrder"),
      ) as Base58EncodedBytes,
      encoding: "base58",
      offset: 0n,
    },
  };
};

export const limitOrderOwnerFilter = (
  owner: Address,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: owner,
      encoding: "base58",
      offset: 8n + 32n,
    },
  };
};

export const limitOrderLbPairFilter = (
  lbPair: Address,
): GetProgramAccountsMemcmpFilter => {
  return {
    memcmp: {
      bytes: lbPair,
      encoding: "base58",
      offset: 8n,
    },
  };
};
