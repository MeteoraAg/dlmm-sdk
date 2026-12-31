import { findAssociatedTokenPda } from "@solana-program/token-2022";
import { AccountMeta, Address } from "@solana/kit";
import type { DLMM } from "../dlmm";
import { resolveTransferHook, TokenTransfer } from "../helpers/token2022";
import {
  ActionType,
  RemainingAccountsInfoSlice,
  TokenReserve,
  TransferDirection,
} from "../types";

function getReward(dlmm: DLMM, rewardIndex?: number): TokenReserve {
  const reward = rewardIndex === undefined ? null : dlmm.rewards[rewardIndex];
  if (!reward) throw new Error(`Reward ${rewardIndex} is not initialized`);
  return reward;
}

export async function getTransferHookAccounts(
  dlmm: DLMM,
  owner: Address,
  directionX: TransferDirection,
  directionY: TransferDirection,
): Promise<{
  slices: RemainingAccountsInfoSlice[];
  accounts: AccountMeta[];
}> {
  const [accountsX, accountsY] = await Promise.all([
    resolveTokenTransferHook(dlmm, dlmm.tokenX, directionX, owner),
    resolveTokenTransferHook(dlmm, dlmm.tokenY, directionY, owner),
  ]);
  return {
    slices: [
      {
        accountsType: { __kind: "TransferHookX" },
        length: accountsX.length,
      },
      {
        accountsType: { __kind: "TransferHookY" },
        length: accountsY.length,
      },
    ],
    accounts: [...accountsX, ...accountsY],
  };
}

export async function getRewardTransferHookAccounts(
  dlmm: DLMM,
  rewardIndex: number,
  owner: Address,
): Promise<{
  slices: RemainingAccountsInfoSlice[];
  accounts: AccountMeta[];
}> {
  const accounts = await resolveTokenTransferHook(
    dlmm,
    getReward(dlmm, rewardIndex),
    "fromPool",
    owner,
  );
  return {
    slices: [
      {
        accountsType: { __kind: "TransferHookReward" },
        length: accounts.length,
      },
    ],
    accounts,
  };
}

export async function resolveTokenTransferHook(
  dlmm: DLMM,
  token: TokenReserve,
  direction: TransferDirection,
  owner: Address,
): Promise<AccountMeta[]> {
  if (token.transferHookAccountMetas.length === 0) return [];

  const [userToken] = await findAssociatedTokenPda({
    mint: token.publicKey,
    owner,
    tokenProgram: token.owner,
  });
  const transfers: TokenTransfer[] = [];
  if (direction !== "fromPool") {
    transfers.push({
      source: userToken,
      destination: token.reserve,
      authority: owner,
    });
  }
  if (direction !== "toPool") {
    transfers.push({
      source: token.reserve,
      destination: userToken,
      authority: dlmm.pubkey,
      recipient: owner,
    });
  }
  const accounts = await Promise.all(
    transfers.map((transfer) =>
      resolveTransferHook(dlmm.rpc, token.mint, transfer),
    ),
  );
  return accounts.flat();
}

export function getPotentialToken2022IxDataAndAccounts(
  dlmm: DLMM,
  actionType: ActionType,
  rewardIndex?: number,
): { slices: RemainingAccountsInfoSlice[]; accounts: AccountMeta[] } {
  if (actionType === ActionType.Liquidity) {
    const { tokenX, tokenY } = dlmm;
    return {
      slices: [
        {
          accountsType: { __kind: "TransferHookX" },
          length: tokenX.transferHookAccountMetas.length,
        },
        {
          accountsType: { __kind: "TransferHookY" },
          length: tokenY.transferHookAccountMetas.length,
        },
      ],
      accounts: [
        ...tokenX.transferHookAccountMetas,
        ...tokenY.transferHookAccountMetas,
      ],
    };
  }

  const { transferHookAccountMetas } = getReward(dlmm, rewardIndex);
  return {
    slices: [
      {
        accountsType: { __kind: "TransferHookReward" },
        length: transferHookAccountMetas.length,
      },
    ],
    accounts: transferHookAccountMetas,
  };
}
