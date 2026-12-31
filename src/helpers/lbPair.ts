import {
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  address,
  type Address,
  containsBytes,
  fetchEncodedAccount,
} from "@solana/kit";
import { CollectFeeMode, DEFAULT_ADDRESS, FunctionType } from "../constants";
import { decodeLbPair, LB_PAIR_DISCRIMINATOR } from "../generated";
import { DlmmRpc, LbPair } from "../types";
import { type Cluster } from "./utils";

/**
 * It fetches the pool account from the AMM program, and returns the mint addresses for the two tokens
 * @param {DlmmRpc} rpc - DlmmRpc - The RPC of the Solana cluster
 * @param {string} poolAddress - The address of the pool account.
 * @returns The tokenAMint and tokenBMint addresses for the pool.
 */
export async function getTokensMintFromPoolAddress(
  rpc: DlmmRpc,
  poolAddress: string,
  opt?: {
    cluster?: Cluster;
    programAddress?: Address;
  },
) {
  const poolAccount = await fetchEncodedAccount(rpc, address(poolAddress));

  if (
    !poolAccount.exists ||
    !containsBytes(poolAccount.data, LB_PAIR_DISCRIMINATOR, 0)
  )
    throw new Error(`Pool account not found at ${poolAddress}`);

  const { tokenXMint, tokenYMint } = decodeLbPair(poolAccount).data;

  return {
    tokenXMint,
    tokenYMint,
  };
}

export function getTokenProgramId(lbPairState: LbPair) {
  const getTokenProgramIdByFlag = (flag: number) => {
    return flag == 0 ? TOKEN_PROGRAM_ADDRESS : TOKEN_2022_PROGRAM_ADDRESS;
  };
  return {
    tokenXProgram: getTokenProgramIdByFlag(lbPairState.tokenMintXProgramFlag),
    tokenYProgram: getTokenProgramIdByFlag(lbPairState.tokenMintYProgramFlag),
  };
}

export function isSupportLimitOrder(lbPairState: LbPair) {
  const functionType: FunctionType = lbPairState.parameters.functionType;
  switch (functionType) {
    case FunctionType.LimitOrder:
      return true;
    case FunctionType.LiquidityMining:
      return false;
    case FunctionType.Undetermined:
      return lbPairState.rewardInfos.every(
        (rewardInfo) => rewardInfo.mint === DEFAULT_ADDRESS,
      );
    default:
      throw new Error("Invalid function type");
  }
}

export interface FeeMode {
  feeOnInput: boolean;
  feeOnTokenX: boolean;
}

export function getFeeMode(lbPairState: LbPair, swapForY: boolean): FeeMode {
  const collectFeeMode: CollectFeeMode = lbPairState.parameters.collectFeeMode;

  let feeOnInput: boolean;
  let feeOnTokenX: boolean;

  switch (collectFeeMode) {
    case CollectFeeMode.InputOnly:
      feeOnInput = true;
      feeOnTokenX = swapForY;
      break;
    case CollectFeeMode.OnlyY:
      feeOnInput = !swapForY;
      feeOnTokenX = false;
      break;
    default:
      throw new Error("Invalid collect fee mode");
  }

  return {
    feeOnInput,
    feeOnTokenX,
  };
}
