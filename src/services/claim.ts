import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
} from "@solana-program/token-2022";
import { Instruction, TransactionSigner } from "@solana/kit";
import {
  DEFAULT_ADDRESS,
  MAX_CLAIM_ALL_ALLOWED,
  NATIVE_MINT,
} from "../constants";
import type { DLMM } from "../dlmm";
import {
  getClaimFee2Instruction,
  getClaimReward2Instruction,
} from "../generated";
import { deriveEventAuthority } from "../helpers/derive";
import {
  chunkBinIds,
  getBinArrayAccountMetasCoverage,
  getPositionBinsWithLiquidity,
  isPositionNoFee,
  isPositionNoReward,
} from "../helpers/position";
import { unwrapSOLInstruction } from "../helpers/token";
import { chunks } from "../helpers/utils";
import { LbPosition, MEMO_PROGRAM_ID } from "../types";
import { getRewardTransferHookAccounts } from "./transferHook";

export interface ClaimLMRewardParams {
  owner: TransactionSigner;
  position: LbPosition;
}

export interface ClaimAllLMRewardsParams {
  owner: TransactionSigner;
  positions: LbPosition[];
}

export interface ClaimSwapFeeParams {
  owner: TransactionSigner;
  position: LbPosition;
}

export interface ClaimAllSwapFeeParams {
  owner: TransactionSigner;
  positions: LbPosition[];
}

export interface ClaimAllRewardsByPositionParams {
  owner: TransactionSigner;
  position: LbPosition;
}

export interface ClaimAllRewardsParams {
  owner: TransactionSigner;
  positions: LbPosition[];
}

interface CreateClaimBuildMethodParams {
  owner: TransactionSigner;
  position: LbPosition;
}

interface CreateClaimSwapFeeMethodParams {
  owner: TransactionSigner;
  position: LbPosition;
}

export async function claimLMReward(
  dlmm: DLMM,
  { owner, position }: ClaimLMRewardParams,
): Promise<{ instructions: Instruction[] }[]> {
  if (isPositionNoReward(position.positionData)) {
    throw new Error("No LM reward to claim");
  }

  const claimTransactions = await createClaimBuildMethod(dlmm, {
    owner,
    position,
  });

  if (!claimTransactions.length) return;

  return claimTransactions.map((tx) => {
    return { instructions: tx.instructions };
  });
}

export async function claimAllLMRewards(
  dlmm: DLMM,
  { owner, positions }: ClaimAllLMRewardsParams,
): Promise<{ instructions: Instruction[] }[]> {
  if (
    positions.every((position) => isPositionNoReward(position.positionData))
  ) {
    throw new Error("No LM reward to claim");
  }

  const claimAllTxs = (
    await Promise.all(
      positions
        .filter(
          ({ positionData: { rewardOne, rewardTwo } }) =>
            rewardOne !== 0n || rewardTwo !== 0n,
        )
        .map(async (position, idx) => {
          return await createClaimBuildMethod(dlmm, {
            owner,
            position,
          });
        }),
    )
  ).flat();

  const chunkedClaimAllTx = chunks(claimAllTxs, MAX_CLAIM_ALL_ALLOWED);

  if (chunkedClaimAllTx.length === 0) return [];

  return chunkedClaimAllTx.map((txs) => {
    const ixs = txs.map((t) => t.instructions).flat();

    return { instructions: ixs };
  });
}

export async function claimSwapFee(
  dlmm: DLMM,
  { owner, position }: ClaimSwapFeeParams,
): Promise<{ instructions: Instruction[] }[]> {
  if (isPositionNoFee(position.positionData)) {
    throw new Error("No fee to claim");
  }

  const claimFeeTxs = await createClaimSwapFeeMethod(dlmm, {
    owner,
    position,
  });

  return claimFeeTxs.map((tx) => {
    return { instructions: tx.instructions };
  });
}

export async function claimAllSwapFee(
  dlmm: DLMM,
  { owner, positions }: ClaimAllSwapFeeParams,
): Promise<{ instructions: Instruction[] }[]> {
  if (positions.every((position) => isPositionNoFee(position.positionData))) {
    throw new Error("No fee to claim");
  }

  const claimAllTxs = (
    await Promise.all(
      positions
        .filter(
          ({ positionData: { feeX, feeY } }) => feeX !== 0n || feeY !== 0n,
        )
        .map(async (position) => {
          return await createClaimSwapFeeMethod(dlmm, {
            owner,
            position,
          });
        }),
    )
  ).flat();

  const chunkedClaimAllTx = chunks(claimAllTxs, MAX_CLAIM_ALL_ALLOWED);

  if (chunkedClaimAllTx.length === 0) return [];

  return chunkedClaimAllTx.map((tx) => {
    const ixs = tx.map((t) => t.instructions).flat();

    return { instructions: ixs };
  });
}

export async function claimAllRewardsByPosition(
  dlmm: DLMM,
  { owner, position }: ClaimAllRewardsByPositionParams,
): Promise<{ instructions: Instruction[] }[]> {
  if (
    isPositionNoFee(position.positionData) &&
    isPositionNoReward(position.positionData)
  ) {
    throw new Error("No fee/reward to claim");
  }

  const claimAllSwapFeeTxs = await createClaimSwapFeeMethod(dlmm, {
    owner,
    position,
  });

  const claimAllLMTxs = await createClaimBuildMethod(dlmm, {
    owner,
    position,
  });

  const claimAllTxs = chunks(
    [...claimAllSwapFeeTxs, ...claimAllLMTxs],
    MAX_CLAIM_ALL_ALLOWED,
  );

  return claimAllTxs.map((txs) => {
    const instructions = txs.flatMap((tx) => tx.instructions);

    return { instructions };
  });
}

export async function claimAllRewards(
  dlmm: DLMM,
  { owner, positions }: ClaimAllRewardsParams,
): Promise<{ instructions: Instruction[] }[]> {
  // Filter only position with fees and/or rewards
  positions = positions.filter(
    ({ positionData: { feeX, feeY, rewardOne, rewardTwo } }) =>
      feeX !== 0n || feeY !== 0n || rewardOne !== 0n || rewardTwo !== 0n,
  );

  const claimAllSwapFeeTxs = (
    await Promise.all(
      positions.map(async (position) => {
        return await createClaimSwapFeeMethod(dlmm, {
          owner,
          position,
        });
      }),
    )
  ).flat();

  const claimAllLMTxs = (
    await Promise.all(
      positions.map(async (position) => {
        return await createClaimBuildMethod(dlmm, {
          owner,
          position,
        });
      }),
    )
  ).flat();

  const transactions = chunks(
    [...claimAllSwapFeeTxs, ...claimAllLMTxs],
    MAX_CLAIM_ALL_ALLOWED,
  );

  return transactions.map((txs) => {
    const instructions = txs.flatMap((i) => i.instructions);

    return { instructions };
  });
}

export async function createClaimBuildMethod(
  dlmm: DLMM,
  { owner, position }: CreateClaimBuildMethodParams,
): Promise<{ instructions: Instruction[] }[]> {
  // Avoid to attempt to load uninitialized bin array on the program
  const chunkedBinRange = chunkBinIds(
    getPositionBinsWithLiquidity(position.positionData).map(
      ({ binId }) => binId,
    ),
  );

  const claimTransactions: { instructions: Instruction[] }[] = [];

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  for (const {
    lowerBinId: chunkedLowerBinId,
    upperBinId: chunkedUpperBinId,
  } of chunkedBinRange) {
    const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
      chunkedLowerBinId,
      chunkedUpperBinId,
      dlmm.pubkey,
      dlmm.programAddress,
    );

    for (let i = 0; i < 2; i++) {
      const rewardInfo = dlmm.lbPair.rewardInfos[i];
      if (!rewardInfo || rewardInfo.mint === DEFAULT_ADDRESS) continue;

      const preInstructions: Instruction[] = [];
      const [userRewardToken] = await findAssociatedTokenPda({
        mint: rewardInfo.mint,
        owner: position.positionData.owner,
        tokenProgram: dlmm.rewards[i].owner,
      });

      const createUserTokenIx = getCreateAssociatedTokenIdempotentInstruction({
        payer: owner,
        ata: userRewardToken,
        owner: position.positionData.owner,
        mint: rewardInfo.mint,
        tokenProgram: dlmm.rewards[i].owner,
      });

      preInstructions.push(createUserTokenIx);

      const { slices, accounts: transferHookAccounts } =
        await getRewardTransferHookAccounts(
          dlmm,
          i,
          position.positionData.owner,
        );

      const claimRewardIx = getClaimReward2Instruction(
        {
          lbPair: dlmm.pubkey,
          sender: owner,
          position: position.publicKey,
          rewardVault: rewardInfo.vault,
          rewardMint: rewardInfo.mint,
          tokenProgram: dlmm.rewards[i].owner,
          userTokenAccount: userRewardToken,
          memoProgram: MEMO_PROGRAM_ID,
          eventAuthority,
          program: dlmm.programAddress,
          rewardIndex: BigInt(i),
          minBinId: chunkedLowerBinId,
          maxBinId: chunkedUpperBinId,
          remainingAccountsInfo: {
            slices,
          },
        },
        { programAddress: dlmm.programAddress },
      );

      claimTransactions.push({
        instructions: [
          ...preInstructions,
          {
            ...claimRewardIx,
            accounts: [
              ...claimRewardIx.accounts,
              ...transferHookAccounts,
              ...binArrayAccountsMeta,
            ],
          },
        ],
      });
    }
  }

  return claimTransactions;
}

export async function createClaimSwapFeeMethod(
  dlmm: DLMM,
  { owner, position }: CreateClaimSwapFeeMethodParams,
): Promise<{ instructions: Instruction[] }[]> {
  // Avoid to attempt to load uninitialized bin array on the program
  const chunkedBinRange = chunkBinIds(
    getPositionBinsWithLiquidity(position.positionData).map(
      ({ binId }) => binId,
    ),
  );

  const claimFeeTxs: { instructions: Instruction[] }[] = [];

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  for (const {
    lowerBinId: chunkedLowerBinId,
    upperBinId: chunkedUpperBinId,
  } of chunkedBinRange) {
    const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
      chunkedLowerBinId,
      chunkedUpperBinId,
      dlmm.pubkey,
      dlmm.programAddress,
    );

    const { feeOwner, owner: positionOwner } = position.positionData;

    const walletToReceiveFee =
      feeOwner === DEFAULT_ADDRESS ? positionOwner : feeOwner;

    const preInstructions: Instruction[] = [];

    const [userTokenX] = await findAssociatedTokenPda({
      mint: dlmm.lbPair.tokenXMint,
      owner: walletToReceiveFee,
      tokenProgram: dlmm.tokenX.owner,
    });

    const [userTokenY] = await findAssociatedTokenPda({
      mint: dlmm.lbPair.tokenYMint,
      owner: walletToReceiveFee,
      tokenProgram: dlmm.tokenY.owner,
    });

    const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: owner,
      ata: userTokenX,
      owner: walletToReceiveFee,
      mint: dlmm.lbPair.tokenXMint,
      tokenProgram: dlmm.tokenX.owner,
    });

    const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: owner,
      ata: userTokenY,
      owner: walletToReceiveFee,
      mint: dlmm.lbPair.tokenYMint,
      tokenProgram: dlmm.tokenY.owner,
    });

    preInstructions.push(createUserTokenXIx);
    preInstructions.push(createUserTokenYIx);

    const postInstructions: Array<Instruction> = [];
    if (
      [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
      walletToReceiveFee === owner.address &&
      !dlmm.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(owner);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const { slices, accounts: transferHookAccounts } =
      await dlmm.getTransferHookAccounts(
        walletToReceiveFee,
        "fromPool",
        "fromPool",
      );

    const claimFeeIx = getClaimFee2Instruction(
      {
        lbPair: dlmm.pubkey,
        sender: owner,
        position: position.publicKey,
        reserveX: dlmm.lbPair.reserveX,
        reserveY: dlmm.lbPair.reserveY,
        tokenProgramX: dlmm.tokenX.owner,
        tokenProgramY: dlmm.tokenY.owner,
        tokenXMint: dlmm.tokenX.publicKey,
        tokenYMint: dlmm.tokenY.publicKey,
        userTokenX,
        userTokenY,
        memoProgram: MEMO_PROGRAM_ID,
        eventAuthority,
        program: dlmm.programAddress,
        minBinId: chunkedLowerBinId,
        maxBinId: chunkedUpperBinId,
        remainingAccountsInfo: {
          slices,
        },
      },
      { programAddress: dlmm.programAddress },
    );

    claimFeeTxs.push({
      instructions: [
        ...preInstructions,
        {
          ...claimFeeIx,
          accounts: [
            ...claimFeeIx.accounts,
            ...transferHookAccounts,
            ...binArrayAccountsMeta,
          ],
        },
        ...postInstructions,
      ],
    });
  }

  return claimFeeTxs;
}
