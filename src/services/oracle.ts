import {
  assertAccountsExist,
  fetchEncodedAccounts,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import type { DLMM } from "../dlmm";
import { decodeLbPair, getIncreaseOracleLengthInstruction } from "../generated";
import { IDynamicOracle, wrapOracle } from "../helpers/oracle";
import { getEventAccounts } from "./common";

// An instruction can grow an account by 10,240 bytes, 32 per observation
const MAX_OBSERVATIONS_PER_INSTRUCTION = 320n;

export async function getOracle(dlmm: DLMM): Promise<IDynamicOracle> {
  const oracleAddress = dlmm.lbPair.oracle;
  const accounts = await fetchEncodedAccounts(dlmm.rpc, [
    oracleAddress,
    dlmm.pubkey,
  ]);
  assertAccountsExist(accounts);
  const [oracleAccountInfo, lbPairAccountInfo] = accounts;

  const lbPairState = decodeLbPair(lbPairAccountInfo).data;

  return wrapOracle(
    oracleAddress,
    oracleAccountInfo.data,
    dlmm.lbPair.binStep,
    lbPairState.activeId,
    dlmm.tokenX.mint.data.decimals,
    dlmm.tokenY.mint.data.decimals,
  );
}

export async function increaseOracleLength(
  dlmm: DLMM,
  lengthToAdd: bigint,
  funder: TransactionSigner,
): Promise<{ instructions: Instruction[] }> {
  const eventAccounts = await getEventAccounts(dlmm);
  const instructions: Instruction[] = [];
  let lengthLeft = lengthToAdd;

  do {
    const length =
      lengthLeft < MAX_OBSERVATIONS_PER_INSTRUCTION
        ? lengthLeft
        : MAX_OBSERVATIONS_PER_INSTRUCTION;
    instructions.push(
      getIncreaseOracleLengthInstruction(
        {
          oracle: dlmm.lbPair.oracle,
          funder,
          ...eventAccounts,
          lengthToAdd: length,
        },
        { programAddress: dlmm.programAddress },
      ),
    );
    lengthLeft -= length;
  } while (lengthLeft > 0n);

  return { instructions };
}
