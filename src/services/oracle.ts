import {
  assertAccountsExist,
  fetchEncodedAccounts,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import { type DLMM } from "../dlmm";
import { decodeLbPair, getIncreaseOracleLengthInstruction } from "../generated";
import { deriveEventAuthority } from "../helpers/derive";
import { IDynamicOracle, wrapOracle } from "../helpers/oracle";
import { LbPair } from "../types";

export async function getOracle(dlmm: DLMM): Promise<IDynamicOracle> {
  const oracleAddress = dlmm.lbPair.oracle;
  const accounts = await fetchEncodedAccounts(dlmm.rpc, [
    oracleAddress,
    dlmm.pubkey,
  ]);
  assertAccountsExist(accounts);
  const [oracleAccountInfo, lbPairAccountInfo] = accounts;

  const lbPairState: LbPair = decodeLbPair(lbPairAccountInfo).data;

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
  const oracleAddress = dlmm.lbPair.oracle;

  const [eventAuthority] = await deriveEventAuthority(dlmm.programAddress);

  const increaseOracleLengthIx = getIncreaseOracleLengthInstruction(
    {
      oracle: oracleAddress,
      funder,
      eventAuthority,
      program: dlmm.programAddress,
      lengthToAdd,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [increaseOracleLengthIx] };
}
