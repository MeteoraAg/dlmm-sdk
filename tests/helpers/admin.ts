import {
  createKeyPairSignerFromBytes,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import type { LiteSVM } from "litesvm";
import { getCreateOperatorAccountInstruction } from "../../src/generated";
import { deriveOperator } from "../../src/helpers";
import { sendTransaction } from "./svm";

// bossj3JvwiNK7pvjr149DqdtJxf2gdygbcmEPTkb2F1
export const LOCAL_ADMIN_KEYPAIR = await createKeyPairSignerFromBytes(
  Uint8Array.from([
    230, 207, 238, 109, 95, 154, 47, 93, 183, 250, 147, 189, 87, 15, 117, 184,
    44, 91, 94, 231, 126, 140, 238, 134, 29, 58, 8, 182, 88, 22, 113, 234, 8,
    234, 192, 109, 87, 125, 190, 55, 129, 173, 227, 8, 104, 201, 104, 13, 31,
    178, 74, 80, 54, 14, 77, 78, 226, 57, 47, 122, 166, 165, 57, 144,
  ]),
);

export enum OperatorPermission {
  InitializePresetParameter,
  ClosePresetParameter,
  SetPairStatus,
  UpdateFeeParameters,
  SetActivationPoint,
  InitializePermissionedPool,
  InitializeTokenBadge,
  CloseTokenBadge,
  InitializeReward,
  UpdateRewardFunder,
  UpdateRewardDuration,
  ResetTombstoneFields,
  ClaimProtocolFee,
  ZapProtocolFee,
  GoToABin,
}

export function encodeOperatorPermissions(
  permissions: OperatorPermission[],
): bigint {
  return permissions.reduce((acc, perm) => {
    return acc | (1n << BigInt(perm));
  }, 0n);
}

export async function createWhitelistOperator(
  svm: LiteSVM,
  admin: KeyPairSigner,
  whitelistOperator: Address,
  permissions: OperatorPermission[],
  programAddress: Address,
) {
  const encodedPermissions = encodeOperatorPermissions(permissions);

  const operatorPda = await deriveOperator(whitelistOperator, programAddress);

  const operatorAccount = svm.getAccount(operatorPda);
  if (operatorAccount.exists) {
    return operatorPda;
  }

  const createWhitelistOperatorIx = getCreateOperatorAccountInstruction(
    {
      signer: admin,
      payer: admin,
      operator: operatorPda,
      whitelistedSigner: whitelistOperator,
      systemProgram: SYSTEM_PROGRAM_ADDRESS,
      permission: encodedPermissions,
    },
    { programAddress },
  );

  await sendTransaction(svm, [createWhitelistOperatorIx], admin);

  return operatorPda;
}
