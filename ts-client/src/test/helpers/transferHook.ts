import {
  AccountRole,
  fixEncoderSize,
  getAddressEncoder,
  getBytesEncoder,
  getProgramDerivedAddress,
  getU32Decoder,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type KeyPairSigner,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import { sendTransaction, TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS } from "./svm";

const INITIALIZE_EXTRA_ACCOUNT_META_LIST_DISCRIMINATOR: ReadonlyUint8Array =
  new Uint8Array([92, 197, 174, 197, 41, 124, 19, 3]);

const COUNTER_ACCOUNT_DISCRIMINATOR_SIZE = 8;

export async function deriveCounter(mint: Address): Promise<Address> {
  const [counter] = await getProgramDerivedAddress({
    programAddress: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
    seeds: ["counter", getAddressEncoder().encode(mint)],
  });
  return counter;
}

export async function deriveExtraAccountMetaList(
  mint: Address,
): Promise<Address> {
  const [extraAccountMetaList] = await getProgramDerivedAddress({
    programAddress: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
    seeds: ["extra-account-metas", getAddressEncoder().encode(mint)],
  });
  return extraAccountMetaList;
}

export async function createExtraAccountMetaListAndCounter(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
): Promise<[extraAccountMetaList: Address, counterAccount: Address]> {
  const extraAccountMetaList = await deriveExtraAccountMetaList(mint);
  const counterAccount = await deriveCounter(mint);

  const accounts: readonly (AccountMeta | AccountSignerMeta)[] = [
    {
      address: payer.address,
      role: AccountRole.WRITABLE_SIGNER,
      signer: payer,
    },
    { address: extraAccountMetaList, role: AccountRole.WRITABLE },
    { address: mint, role: AccountRole.READONLY },
    { address: counterAccount, role: AccountRole.WRITABLE },
    { address: TOKEN_2022_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    { address: ASSOCIATED_TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
  ];

  await sendTransaction(
    svm,
    [
      {
        programAddress: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
        accounts,
        data: fixEncoderSize(getBytesEncoder(), 8).encode(
          INITIALIZE_EXTRA_ACCOUNT_META_LIST_DISCRIMINATOR,
        ),
      },
    ],
    payer,
  );
  return [extraAccountMetaList, counterAccount];
}

/**
 * The accounts a Token-2022 transfer of `mint` needs appended for the counter
 * hook: the extra account meta list, the counter and the hook program.
 */
export async function getTransferHookAccountMetas(
  mint: Address,
): Promise<AccountMeta[]> {
  return [
    {
      address: await deriveExtraAccountMetaList(mint),
      role: AccountRole.READONLY,
    },
    { address: await deriveCounter(mint), role: AccountRole.WRITABLE },
    {
      address: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
      role: AccountRole.READONLY,
    },
  ];
}

/**
 * Reads how many transfers the hook has counted for `mint`.
 */
export async function getTransferHookCount(
  svm: LiteSVM,
  mint: Address,
): Promise<number> {
  const account = svm.getAccount(await deriveCounter(mint));
  if (!account.exists) {
    throw new Error(`Counter account for ${mint} does not exist`);
  }
  return getU32Decoder().decode(
    account.data,
    COUNTER_ACCOUNT_DISCRIMINATOR_SIZE,
  );
}
