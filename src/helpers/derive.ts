import {
  AccountRole,
  getAddressEncoder,
  getI32Encoder,
  getI64Encoder,
  getProgramDerivedAddress,
  getU16Encoder,
  getU32Encoder,
  getU64Encoder,
  type AccountMeta,
  type Address,
} from "@solana/kit";
import { DLMM } from "../dlmm";
import { ILM_BASE } from "../constants";

const addressEncoder = getAddressEncoder();

/** private */
function sortTokenMints(tokenX: Address, tokenY: Address) {
  const tokenXBytes = addressEncoder.encode(tokenX);
  const tokenYBytes = addressEncoder.encode(tokenY);
  const index = tokenXBytes.findIndex((byte, i) => byte !== tokenYBytes[i]);
  const [minKey, maxKey] =
    index !== -1 && tokenXBytes[index] > tokenYBytes[index]
      ? [tokenY, tokenX]
      : [tokenX, tokenY];
  return [minKey, maxKey];
}
/** private */

export function derivePresetParameterWithIndex(
  index: number,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: ["preset_parameter2", getU16Encoder().encode(index)],
  });
}

export function deriveLbPairWithPresetParamWithIndexKey(
  presetParameterKey: Address,
  tokenX: Address,
  tokenY: Address,
  programAddress: Address,
) {
  const [minKey, maxKey] = sortTokenMints(tokenX, tokenY);
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      addressEncoder.encode(presetParameterKey),
      addressEncoder.encode(minKey),
      addressEncoder.encode(maxKey),
    ],
  });
}

/**
 *
 * @deprecated Use derivePresetParameter2
 */
export function derivePresetParameter(
  binStep: number,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: ["preset_parameter", getU16Encoder().encode(binStep)],
  });
}

export function derivePresetParameter2(
  binStep: number,
  baseFactor: number,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      "preset_parameter",
      getU16Encoder().encode(binStep),
      getU16Encoder().encode(baseFactor),
    ],
  });
}

export function deriveLbPair2(
  tokenX: Address,
  tokenY: Address,
  binStep: number,
  baseFactor: number,
  programAddress: Address,
) {
  const [minKey, maxKey] = sortTokenMints(tokenX, tokenY);
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      addressEncoder.encode(minKey),
      addressEncoder.encode(maxKey),
      getU16Encoder().encode(binStep),
      getU16Encoder().encode(baseFactor),
    ],
  });
}

/**
 *
 * @deprecated Use deriveLbPair2
 */

export function deriveLbPair(
  tokenX: Address,
  tokenY: Address,
  binStep: number,
  programAddress: Address,
) {
  const [minKey, maxKey] = sortTokenMints(tokenX, tokenY);
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      addressEncoder.encode(minKey),
      addressEncoder.encode(maxKey),
      getU16Encoder().encode(binStep),
    ],
  });
}

export function deriveCustomizablePermissionlessLbPair(
  tokenX: Address,
  tokenY: Address,
  programAddress: Address,
) {
  const [minKey, maxKey] = sortTokenMints(tokenX, tokenY);
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      addressEncoder.encode(ILM_BASE),
      addressEncoder.encode(minKey),
      addressEncoder.encode(maxKey),
    ],
  });
}

export function derivePermissionLbPair(
  baseKey: Address,
  tokenX: Address,
  tokenY: Address,
  binStep: number,
  programAddress: Address,
) {
  const [minKey, maxKey] = sortTokenMints(tokenX, tokenY);
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      addressEncoder.encode(baseKey),
      addressEncoder.encode(minKey),
      addressEncoder.encode(maxKey),
      getU16Encoder().encode(binStep),
    ],
  });
}

export function deriveOracle(lbPair: Address, programAddress: Address) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: ["oracle", addressEncoder.encode(lbPair)],
  });
}

export function derivePosition(
  lbPair: Address,
  base: Address,
  lowerBinId: number,
  width: number,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      "position",
      addressEncoder.encode(lbPair),
      addressEncoder.encode(base),
      getI32Encoder().encode(lowerBinId),
      getU32Encoder().encode(width),
    ],
  });
}

export function deriveBinArray(
  lbPair: Address,
  index: bigint,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [
      "bin_array",
      addressEncoder.encode(lbPair),
      getI64Encoder().encode(index),
    ],
  });
}

export function deriveReserve(
  token: Address,
  lbPair: Address,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [addressEncoder.encode(lbPair), addressEncoder.encode(token)],
  });
}

export function deriveTokenBadge(mint: Address, programAddress: Address) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: ["token_badge", addressEncoder.encode(mint)],
  });
}

export function deriveEventAuthority(programAddress: Address) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: ["__event_authority"],
  });
}

export function deriveRewardVault(
  lbPair: Address,
  rewardIndex: bigint,
  programAddress: Address,
) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [addressEncoder.encode(lbPair), getU64Encoder().encode(rewardIndex)],
  });
}

export function derivePlaceHolderAccountMeta(
  programAddress: Address,
): AccountMeta {
  return {
    address: programAddress,
    role: AccountRole.READONLY,
  };
}

export async function deriveOperator(
  whitelistedSigner: Address,
  programAddress: Address,
) {
  return (
    await getProgramDerivedAddress({
      programAddress,
      seeds: ["operator", addressEncoder.encode(whitelistedSigner)],
    })
  )[0];
}
