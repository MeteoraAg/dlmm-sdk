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
import {
  createAtaIdempotent,
  getEventAccounts,
  withRemainingAccounts,
} from "./common";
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

interface Claim {
  instructions: Instruction[];
}

/** Packs the claims into as few transactions as allowed. */
function packClaims(claims: Claim[]): Claim[] {
  return chunks(claims, MAX_CLAIM_ALL_ALLOWED).map((transaction) => ({
    instructions: transaction.flatMap(({ instructions }) => instructions),
  }));
}

/** The swap fee claims of all positions, followed by their reward claims. */
async function createAllClaims(
  dlmm: DLMM,
  owner: TransactionSigner,
  positions: LbPosition[],
): Promise<Claim[]> {
  const swapFeeClaims = await Promise.all(
    positions.map((position) =>
      createClaimSwapFeeMethod(dlmm, { owner, position }),
    ),
  );
  const rewardClaims = await Promise.all(
    positions.map((position) =>
      createClaimBuildMethod(dlmm, { owner, position }),
    ),
  );
  return packClaims([...swapFeeClaims.flat(), ...rewardClaims.flat()]);
}

export async function claimLMReward(
  dlmm: DLMM,
  { owner, position }: ClaimLMRewardParams,
): Promise<Claim[]> {
  if (isPositionNoReward(position.positionData)) {
    throw new Error("No LM reward to claim");
  }

  return createClaimBuildMethod(dlmm, { owner, position });
}

export async function claimAllLMRewards(
  dlmm: DLMM,
  { owner, positions }: ClaimAllLMRewardsParams,
): Promise<Claim[]> {
  const claimable = positions.filter(
    ({ positionData }) => !isPositionNoReward(positionData),
  );
  if (!claimable.length) {
    throw new Error("No LM reward to claim");
  }

  const claims = await Promise.all(
    claimable.map((position) =>
      createClaimBuildMethod(dlmm, { owner, position }),
    ),
  );
  return packClaims(claims.flat());
}

export async function claimSwapFee(
  dlmm: DLMM,
  { owner, position }: ClaimSwapFeeParams,
): Promise<Claim[]> {
  if (isPositionNoFee(position.positionData)) {
    throw new Error("No fee to claim");
  }

  return createClaimSwapFeeMethod(dlmm, { owner, position });
}

export async function claimAllSwapFee(
  dlmm: DLMM,
  { owner, positions }: ClaimAllSwapFeeParams,
): Promise<Claim[]> {
  const claimable = positions.filter(
    ({ positionData }) => !isPositionNoFee(positionData),
  );
  if (!claimable.length) {
    throw new Error("No fee to claim");
  }

  const claims = await Promise.all(
    claimable.map((position) =>
      createClaimSwapFeeMethod(dlmm, { owner, position }),
    ),
  );
  return packClaims(claims.flat());
}

export async function claimAllRewardsByPosition(
  dlmm: DLMM,
  { owner, position }: ClaimAllRewardsByPositionParams,
): Promise<Claim[]> {
  if (
    isPositionNoFee(position.positionData) &&
    isPositionNoReward(position.positionData)
  ) {
    throw new Error("No fee/reward to claim");
  }

  return createAllClaims(dlmm, owner, [position]);
}

export async function claimAllRewards(
  dlmm: DLMM,
  { owner, positions }: ClaimAllRewardsParams,
): Promise<Claim[]> {
  const claimable = positions.filter(
    ({ positionData }) =>
      !isPositionNoFee(positionData) || !isPositionNoReward(positionData),
  );
  return createAllClaims(dlmm, owner, claimable);
}

/**
 * The bin ranges to claim from, with their bin arrays. They only span bins with
 * liquidity, so that the program is not given an uninitialized bin array.
 */
function getClaimRanges(dlmm: DLMM, position: LbPosition) {
  const binIds = getPositionBinsWithLiquidity(position.positionData).map(
    ({ binId }) => binId,
  );

  return Promise.all(
    chunkBinIds(binIds).map(async ({ lowerBinId, upperBinId }) => ({
      minBinId: lowerBinId,
      maxBinId: upperBinId,
      binArrayAccounts: await getBinArrayAccountMetasCoverage(
        lowerBinId,
        upperBinId,
        dlmm.pubkey,
        dlmm.programAddress,
      ),
    })),
  );
}

export async function createClaimBuildMethod(
  dlmm: DLMM,
  { owner, position }: ClaimLMRewardParams,
): Promise<Claim[]> {
  const ranges = await getClaimRanges(dlmm, position);
  const eventAccounts = await getEventAccounts(dlmm);
  const positionOwner = position.positionData.owner;
  const claims: Claim[] = [];

  for (const { minBinId, maxBinId, binArrayAccounts } of ranges) {
    for (let i = 0; i < 2; i++) {
      const rewardInfo = dlmm.lbPair.rewardInfos[i];
      if (rewardInfo.mint === DEFAULT_ADDRESS) continue;

      const reward = dlmm.rewards[i];
      if (!reward) throw new Error(`Reward ${i} is not initialized`);

      const userToken = await createAtaIdempotent(
        owner,
        positionOwner,
        rewardInfo.mint,
        reward.owner,
      );
      const { slices, accounts: transferHookAccounts } =
        await getRewardTransferHookAccounts(dlmm, i, positionOwner);

      const claimRewardIx = getClaimReward2Instruction(
        {
          lbPair: dlmm.pubkey,
          sender: owner,
          position: position.publicKey,
          rewardVault: rewardInfo.vault,
          rewardMint: rewardInfo.mint,
          tokenProgram: reward.owner,
          userTokenAccount: userToken.ata,
          memoProgram: MEMO_PROGRAM_ID,
          ...eventAccounts,
          rewardIndex: BigInt(i),
          minBinId,
          maxBinId,
          remainingAccountsInfo: { slices },
        },
        { programAddress: dlmm.programAddress },
      );

      claims.push({
        instructions: [
          userToken.instruction,
          withRemainingAccounts(claimRewardIx, [
            ...transferHookAccounts,
            ...binArrayAccounts,
          ]),
        ],
      });
    }
  }

  return claims;
}

export async function createClaimSwapFeeMethod(
  dlmm: DLMM,
  { owner, position }: ClaimSwapFeeParams,
): Promise<Claim[]> {
  const ranges = await getClaimRanges(dlmm, position);
  const eventAccounts = await getEventAccounts(dlmm);

  const { feeOwner, owner: positionOwner } = position.positionData;
  const feeReceiver = feeOwner === DEFAULT_ADDRESS ? positionOwner : feeOwner;
  const unwrapsSol =
    [dlmm.tokenX.publicKey, dlmm.tokenY.publicKey].includes(NATIVE_MINT) &&
    feeReceiver === owner.address &&
    !dlmm.opt?.skipSolWrappingOperation;

  const claims: Claim[] = [];

  for (const { minBinId, maxBinId, binArrayAccounts } of ranges) {
    const userTokenX = await createAtaIdempotent(
      owner,
      feeReceiver,
      dlmm.lbPair.tokenXMint,
      dlmm.tokenX.owner,
    );
    const userTokenY = await createAtaIdempotent(
      owner,
      feeReceiver,
      dlmm.lbPair.tokenYMint,
      dlmm.tokenY.owner,
    );
    const postInstructions = unwrapsSol
      ? [await unwrapSOLInstruction(owner)]
      : [];
    const { slices, accounts: transferHookAccounts } =
      await dlmm.getTransferHookAccounts(feeReceiver, "fromPool", "fromPool");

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
        userTokenX: userTokenX.ata,
        userTokenY: userTokenY.ata,
        memoProgram: MEMO_PROGRAM_ID,
        ...eventAccounts,
        minBinId,
        maxBinId,
        remainingAccountsInfo: { slices },
      },
      { programAddress: dlmm.programAddress },
    );

    claims.push({
      instructions: [
        userTokenX.instruction,
        userTokenY.instruction,
        withRemainingAccounts(claimFeeIx, [
          ...transferHookAccounts,
          ...binArrayAccounts,
        ]),
        ...postInstructions,
      ],
    });
  }

  return claims;
}
