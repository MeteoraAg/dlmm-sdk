import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  type Address,
  containsBytes,
  type EncodedAccount,
  fetchEncodedAccounts,
  type GetProgramAccountsDatasizeFilter,
  type GetProgramAccountsMemcmpFilter,
  type MaybeEncodedAccount,
  type ReadonlyUint8Array,
} from "@solana/kit";
import {
  BIN_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR,
  BIN_ARRAY_DISCRIMINATOR,
  type BinArrayBitmapExtension,
  CLAIM_FEE_OPERATOR_DISCRIMINATOR,
  decodeBinArrayBitmapExtension,
  decodeLbPair,
  DUMMY_ZC_ACCOUNT_DISCRIMINATOR,
  LB_PAIR_DISCRIMINATOR,
  LIMIT_ORDER_DISCRIMINATOR,
  OPERATOR_DISCRIMINATOR,
  ORACLE_DISCRIMINATOR,
  POSITION_V2_DISCRIMINATOR,
  PRESET_PARAMETER2_DISCRIMINATOR,
  PRESET_PARAMETER_DISCRIMINATOR,
  TOKEN_BADGE_DISCRIMINATOR,
} from "../generated";
import { AccountName, ChunkCallback, DlmmRpc } from "../types";
import { deriveBinArray } from "./derive";
import { chunks } from "./utils";

export async function chunkedFetchMultiplePoolAccount(
  rpc: DlmmRpc,
  pks: Address[],
  chunkSize: number = 100,
) {
  const accounts = (
    await chunkedGetMultipleAccountInfos(rpc, pks, chunkSize)
  ).map((account) =>
    account.exists && containsBytes(account.data, LB_PAIR_DISCRIMINATOR, 0)
      ? decodeLbPair(account).data
      : null,
  );

  return accounts.filter((account) => account !== null);
}

/** A missing account is `null`, which the return type leaves out. */
export async function chunkedFetchMultipleBinArrayBitmapExtensionAccount(
  rpc: DlmmRpc,
  pks: Address[],
  chunkSize: number = 100,
): Promise<BinArrayBitmapExtension[]> {
  const accounts = (
    await chunkedGetMultipleAccountInfos(rpc, pks, chunkSize)
  ).map((account) =>
    account.exists &&
    containsBytes(account.data, BIN_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR, 0)
      ? decodeBinArrayBitmapExtension(account).data
      : null,
  );

  return accounts as BinArrayBitmapExtension[];
}

export async function chunkedGetMultipleAccountInfos(
  rpc: DlmmRpc,
  pks: Address[],
  chunkSize: number = 100,
) {
  const accountInfos = (
    await Promise.all(
      chunks(pks, chunkSize).map((chunk) => fetchEncodedAccounts(rpc, chunk)),
    )
  ).flat();

  // An account the System Program owns is not initialized
  return accountInfos.map((account): MaybeEncodedAccount =>
    account.exists && account.programAddress === SYSTEM_PROGRAM_ADDRESS
      ? { address: account.address, exists: false }
      : account,
  );
}

export async function fetchBinArrayExistence(
  rpc: DlmmRpc,
  lbPair: Address,
  programAddress: Address,
  binArrayIndexes: bigint[],
): Promise<{ index: bigint; address: Address; exists: boolean }[]> {
  const addresses = await Promise.all(
    binArrayIndexes.map(
      async (index) => (await deriveBinArray(lbPair, index, programAddress))[0],
    ),
  );
  const accounts = await chunkedGetMultipleAccountInfos(rpc, addresses);

  return binArrayIndexes.map((index, i) => ({
    index,
    address: addresses[i],
    exists: accounts[i].exists && accounts[i].programAddress === programAddress,
  }));
}

/** Fetches program accounts by their addresses first and their data in chunks, so that large results stay within the RPC limits. In parallel, `onChunkFetched` gets the chunks in the order they arrive. */
export async function chunkedGetProgramAccounts(
  rpc: DlmmRpc,
  programAddress: Address,
  filters: (
    GetProgramAccountsMemcmpFilter | GetProgramAccountsDatasizeFilter
  )[],
  chunkSize: number = 100,
  onChunkFetched?: ChunkCallback,
  isParallelExecution: boolean = false,
): Promise<{ pubkey: Address; account: EncodedAccount }[]> {
  const accountsWithoutData = await rpc
    .getProgramAccounts(programAddress, {
      encoding: "base64",
      filters,
      dataSlice: { offset: 0, length: 0 },
    })
    .send();

  if (accountsWithoutData.length === 0) {
    return [];
  }

  const pubkeys = accountsWithoutData.map((account) => account.pubkey);
  const totalAccounts = pubkeys.length;

  const chunkedPks = chunks(pubkeys, chunkSize);
  const totalChunks = chunkedPks.length;

  let chunksLoaded = 0;
  let accountsLoaded = 0;

  // Indexed by chunk, so that parallel execution keeps the order
  const chunkResults: MaybeEncodedAccount[][] = new Array(totalChunks);

  const getExistingAccounts = (chunkIndex: number) =>
    chunkResults[chunkIndex].flatMap((account, i) =>
      account.exists
        ? [{ pubkey: pubkeys[chunkIndex * chunkSize + i], account }]
        : [],
    );

  const processChunk = async (chunk: Address[], chunkIndex: number) => {
    chunkResults[chunkIndex] = await fetchEncodedAccounts(rpc, chunk);

    if (onChunkFetched) {
      const chunkAccounts = getExistingAccounts(chunkIndex);
      chunksLoaded++;
      accountsLoaded += chunkAccounts.length;

      onChunkFetched(chunkAccounts, {
        chunksLoaded,
        totalChunks,
        accountsLoaded,
        totalAccounts,
      });
    }
  };

  if (isParallelExecution) {
    // The callback gets the chunks in the order they arrive
    await Promise.all(
      chunkedPks.map((chunk, chunkIndex) => processChunk(chunk, chunkIndex)),
    );
  } else {
    for (let chunkIndex = 0; chunkIndex < chunkedPks.length; chunkIndex++) {
      await processChunk(chunkedPks[chunkIndex], chunkIndex);
    }
  }

  return chunkResults.flatMap((_, chunkIndex) =>
    getExistingAccounts(chunkIndex),
  );
}

const ACCOUNT_DISCRIMINATORS: Record<AccountName, ReadonlyUint8Array> = {
  binArray: BIN_ARRAY_DISCRIMINATOR,
  binArrayBitmapExtension: BIN_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR,
  claimFeeOperator: CLAIM_FEE_OPERATOR_DISCRIMINATOR,
  dummyZcAccount: DUMMY_ZC_ACCOUNT_DISCRIMINATOR,
  lbPair: LB_PAIR_DISCRIMINATOR,
  limitOrder: LIMIT_ORDER_DISCRIMINATOR,
  operator: OPERATOR_DISCRIMINATOR,
  oracle: ORACLE_DISCRIMINATOR,
  positionV2: POSITION_V2_DISCRIMINATOR,
  presetParameter: PRESET_PARAMETER_DISCRIMINATOR,
  presetParameter2: PRESET_PARAMETER2_DISCRIMINATOR,
  tokenBadge: TOKEN_BADGE_DISCRIMINATOR,
};

export function getAccountDiscriminator(
  accountName: AccountName,
): ReadonlyUint8Array {
  return ACCOUNT_DISCRIMINATORS[accountName];
}
