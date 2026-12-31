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

  return accounts.filter(Boolean);
}

export async function chunkedFetchMultipleBinArrayBitmapExtensionAccount(
  rpc: DlmmRpc,
  pks: Address[],
  chunkSize: number = 100,
) {
  const accounts = (
    await chunkedGetMultipleAccountInfos(rpc, pks, chunkSize)
  ).map((account) =>
    account.exists &&
    containsBytes(account.data, BIN_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR, 0)
      ? decodeBinArrayBitmapExtension(account).data
      : null,
  );

  return accounts;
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

/**
 * Fetches program accounts in a chunked manner to handle large result sets.
 *
 * This function uses a two-phase approach to avoid RPC timeouts and response size limits:
 * 1. First fetches only account pubkeys using dataSlice with zero length
 * 2. Then fetches full account data in chunks using getMultipleAccounts
 *
 * This is particularly useful when fetching many accounts (e.g., 1000+ positions)
 * where a single getProgramAccounts call might timeout or exceed the 50MB response limit.
 *
 * @param rpc - The Solana RPC object
 * @param programAddress - The program address to fetch accounts from
 * @param filters - Array of filters to apply (e.g., account discriminator, owner filter)
 * @param chunkSize - Optional number of accounts to fetch per chunk (default: 100)
 * @param onChunkFetched - Optional callback called as each chunk completes (in parallel mode, order not guaranteed)
 * @param isParallelExecution - Optional flag to control execution mode. When true, chunks are fetched in parallel. When false (default), chunks are fetched sequentially.
 * @returns Array of objects containing pubkey and account info
 */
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
  // Fetch only pubkeys using dataSlice with zero length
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

  // Fetch full account data in chunks
  const chunkedPks = chunks(pubkeys, chunkSize);
  const totalChunks = chunkedPks.length;

  // Track progress for callback
  let chunksLoaded = 0;
  let accountsLoaded = 0;

  // Results array to maintain order
  const chunkResults: MaybeEncodedAccount[][] = new Array(totalChunks);

  const processChunk = async (chunk: Address[], chunkIndex: number) => {
    const chunkAccountInfos = await fetchEncodedAccounts(rpc, chunk);
    chunkResults[chunkIndex] = chunkAccountInfos;

    // Call callback if provided
    if (onChunkFetched) {
      const chunkAccounts: {
        pubkey: Address;
        account: EncodedAccount;
      }[] = [];
      const startIdx = chunkIndex * chunkSize;
      for (let i = 0; i < chunkAccountInfos.length; i++) {
        const accountInfo = chunkAccountInfos[i];
        if (accountInfo.exists) {
          chunkAccounts.push({
            pubkey: pubkeys[startIdx + i],
            account: accountInfo,
          });
        }
      }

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
    // Parallel execution (callback progress is approximate due to parallel execution)
    await Promise.all(
      chunkedPks.map((chunk, chunkIndex) => processChunk(chunk, chunkIndex)),
    );
  } else {
    // Sequential execution (callback progress is accurate and in order)
    for (let chunkIndex = 0; chunkIndex < chunkedPks.length; chunkIndex++) {
      await processChunk(chunkedPks[chunkIndex], chunkIndex);
    }
  }

  // Combine all results in order
  const result: { pubkey: Address; account: EncodedAccount }[] = [];
  for (let chunkIndex = 0; chunkIndex < chunkResults.length; chunkIndex++) {
    const chunkAccountInfos = chunkResults[chunkIndex];
    const startIdx = chunkIndex * chunkSize;
    for (let i = 0; i < chunkAccountInfos.length; i++) {
      const accountInfo = chunkAccountInfos[i];
      if (accountInfo.exists) {
        result.push({
          pubkey: pubkeys[startIdx + i],
          account: accountInfo,
        });
      }
    }
  }

  return result;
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
