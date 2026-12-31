import { getTransferSolInstruction } from "@solana-program/system";
import {
  fetchToken,
  findAssociatedTokenPda,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getMintDecoder,
  getMintSize,
  getMultisigSize,
  getSyncNativeInstructionDataEncoder,
  getTokenSize,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  AccountRole,
  type Address,
  assertAccountExists,
  type EncodedAccount,
  fetchEncodedAccount,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { NATIVE_MINT } from "../constants";
import { DlmmRpc, GetOrCreateATAResponse } from "../types";

const ACCOUNT_TYPE_MINT = 1;

// A mint is the base layout alone or, with Token 2022 extensions, the base
// layout padded to the size of a token account, then the account type.
function isMint(account: EncodedAccount): boolean {
  const { data, programAddress } = account;
  if (
    programAddress !== TOKEN_PROGRAM_ADDRESS &&
    programAddress !== TOKEN_2022_PROGRAM_ADDRESS
  ) {
    return false;
  }
  return (
    data.length === getMintSize() ||
    (data.length > getTokenSize() &&
      data.length !== getMultisigSize() &&
      data[getTokenSize()] === ACCOUNT_TYPE_MINT)
  );
}

export async function getTokenDecimals(
  rpc: DlmmRpc,
  mint: Address,
): Promise<number> {
  const account = await fetchEncodedAccount(rpc, mint);
  assertAccountExists(account);
  if (!isMint(account)) {
    throw new Error(`Account ${mint} is not a token mint`);
  }
  const token = getMintDecoder().decode(
    account.data.subarray(0, getMintSize()),
  );
  return token.decimals;
}

export const getOrCreateATAInstruction = async (
  rpc: DlmmRpc,
  tokenMint: Address,
  owner: Address,
  programId: Address,
  payer: TransactionSigner,
): Promise<GetOrCreateATAResponse> => {
  const [toAccount] = await findAssociatedTokenPda({
    mint: tokenMint,
    owner,
    tokenProgram: programId,
  });

  // A wrapped SOL account can be closed by an earlier instruction of the same transaction
  if (tokenMint !== NATIVE_MINT) {
    const account = await fetchEncodedAccount(rpc, toAccount);
    if (account.exists && account.programAddress === programId) {
      return { ataPubKey: toAccount, ix: undefined };
    }
  }

  const ix = getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata: toAccount,
    owner,
    mint: tokenMint,
    tokenProgram: programId,
  });

  return { ataPubKey: toAccount, ix };
};

export async function getTokenBalance(
  rpc: DlmmRpc,
  tokenAccount: Address,
): Promise<bigint> {
  const acc = await fetchToken(rpc, tokenAccount);
  return acc.data.amount;
}

export const wrapSOLInstruction = (
  from: TransactionSigner,
  to: Address,
  amount: bigint,
): Instruction[] => {
  return [
    getTransferSolInstruction({ source: from, destination: to, amount }),
    {
      programAddress: TOKEN_PROGRAM_ADDRESS,
      accounts: [{ address: to, role: AccountRole.WRITABLE }],
      data: getSyncNativeInstructionDataEncoder().encode({}),
    },
  ];
};

export const unwrapSOLInstruction = async (owner: TransactionSigner) => {
  const [wSolATAAccount] = await findAssociatedTokenPda({
    mint: NATIVE_MINT,
    owner: owner.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  return getCloseAccountInstruction(
    { account: wSolATAAccount, destination: owner.address, owner },
    { programAddress: TOKEN_PROGRAM_ADDRESS },
  );
};
