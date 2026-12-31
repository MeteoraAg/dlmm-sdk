import {
  address,
  assertAccountExists,
  containsBytes,
  type Address,
  type MaybeEncodedAccount,
} from "@solana/kit";
import { decodeMint, decodeToken } from "@solana-program/token-2022";
import type { DLMM } from "../dlmm";
import { DEFAULT_ADDRESS } from "../constants";
import {
  decodeBinArrayBitmapExtension,
  decodeLbPair,
  LB_PAIR_DISCRIMINATOR,
} from "../generated";
import { chunkedGetMultipleAccountInfos } from "../helpers/accounts";
import { deriveBinArrayBitmapExtension } from "../helpers/binArray";
import { getMultipleMintsExtraAccountMetasForTransferHook } from "../helpers/token2022";
import { chunks } from "../helpers/utils";
import {
  ClockLayout,
  type BinArrayBitmapExtensionAccount,
  type Clock,
  type DlmmRpc,
  type LbPair,
  type TokenReserve,
} from "../types";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);

export type PoolState = Pick<
  DLMM,
  | "lbPair"
  | "binArrayBitmapExtension"
  | "tokenX"
  | "tokenY"
  | "rewards"
  | "clock"
>;

function decodeLbPairAccount(account: MaybeEncodedAccount): LbPair {
  if (
    !account.exists ||
    !containsBytes(account.data, LB_PAIR_DISCRIMINATOR, 0)
  ) {
    throw new Error(`LB Pair account ${account.address} not found`);
  }
  return decodeLbPair(account).data;
}

function decodeBitmapExtensionAccount(
  account: MaybeEncodedAccount,
): BinArrayBitmapExtensionAccount | null {
  return account.exists
    ? {
        account: decodeBinArrayBitmapExtension(account).data,
        publicKey: account.address,
      }
    : null;
}

function decodeClockAccount(account: MaybeEncodedAccount): Clock {
  assertAccountExists(account);
  return ClockLayout.decode(account.data);
}

/** The vault and mint of token X, token Y and both rewards. An unset reward has the default address in both. */
function getVaultsAndMints({
  reserveX,
  tokenXMint,
  reserveY,
  tokenYMint,
  rewardInfos,
}: LbPair): Address[] {
  return [
    reserveX,
    tokenXMint,
    reserveY,
    tokenYMint,
    ...rewardInfos.flatMap(({ vault, mint }) => [vault, mint]),
  ];
}

/** Decodes the accounts of `getVaultsAndMints`, for one or more pairs. */
async function decodeTokenReserves(
  rpc: DlmmRpc,
  accounts: MaybeEncodedAccount[],
): Promise<(TokenReserve | null)[]> {
  const pairs = chunks(accounts, 2).map(([vault, mint]) => {
    assertAccountExists(vault);
    assertAccountExists(mint);
    return { vault, mint };
  });
  const transferHooks = await getMultipleMintsExtraAccountMetasForTransferHook(
    rpc,
    [...new Map(pairs.map(({ mint }) => [mint.address, mint])).values()].map(
      (mint) => ({ mintAddress: mint.address, mintAccountInfo: mint }),
    ),
  );

  return pairs.map(({ vault, mint }) =>
    mint.address === DEFAULT_ADDRESS
      ? null
      : {
          publicKey: mint.address,
          reserve: vault.address,
          amount: decodeToken(vault).data.amount,
          mint: decodeMint(mint),
          owner: mint.programAddress,
          transferHookAccountMetas: transferHooks.get(mint.address) ?? [],
        },
  );
}

export async function fetchPoolStates(
  rpc: DlmmRpc,
  programAddress: Address,
  lbPairs: Address[],
): Promise<PoolState[]> {
  const extensions = await Promise.all(
    lbPairs.map(
      async (lbPair) =>
        (await deriveBinArrayBitmapExtension(lbPair, programAddress))[0],
    ),
  );
  const accounts = await chunkedGetMultipleAccountInfos(rpc, [
    SYSVAR_CLOCK_ADDRESS,
    ...lbPairs,
    ...extensions,
  ]);
  const clock = decodeClockAccount(accounts[0]);
  const lbPairStates = accounts
    .slice(1, 1 + lbPairs.length)
    .map(decodeLbPairAccount);
  const extensionStates = accounts
    .slice(1 + lbPairs.length)
    .map(decodeBitmapExtensionAccount);

  const reserves = chunks(
    await decodeTokenReserves(
      rpc,
      await chunkedGetMultipleAccountInfos(
        rpc,
        lbPairStates.flatMap(getVaultsAndMints),
      ),
    ),
    4,
  );

  return lbPairStates.map((lbPair, i) => {
    const [tokenX, tokenY, ...rewards] = reserves[i];
    return {
      lbPair,
      binArrayBitmapExtension: extensionStates[i],
      tokenX,
      tokenY,
      rewards,
      clock,
    };
  });
}

/** Reads the state again in one request, since the vaults and mints of a pair do not change. */
export async function refetchPoolState(dlmm: DLMM): Promise<PoolState> {
  const [extension] = await deriveBinArrayBitmapExtension(
    dlmm.pubkey,
    dlmm.programAddress,
  );
  const [clock, lbPair, extensionAccount, ...tokenAccounts] =
    await chunkedGetMultipleAccountInfos(dlmm.rpc, [
      SYSVAR_CLOCK_ADDRESS,
      dlmm.pubkey,
      extension,
      ...getVaultsAndMints(dlmm.lbPair),
    ]);
  const [tokenX, tokenY, ...rewards] = await decodeTokenReserves(
    dlmm.rpc,
    tokenAccounts,
  );

  return {
    lbPair: decodeLbPairAccount(lbPair),
    binArrayBitmapExtension: decodeBitmapExtensionAccount(extensionAccount),
    tokenX,
    tokenY,
    rewards,
    clock: decodeClockAccount(clock),
  };
}
