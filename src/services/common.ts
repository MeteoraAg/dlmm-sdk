import {
  AccountMeta,
  AccountRole,
  Address,
  assertAccountExists,
  type EncodedAccount,
  Instruction,
  type Lamports,
  type MaybeEncodedAccount,
  TransactionSigner,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
} from "@solana-program/token-2022";
import { NATIVE_MINT } from "../constants";
import type { DLMM } from "../dlmm";
import {
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
} from "../generated";
import {
  binIdToBinArrayIndex,
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import { deriveEventAuthority } from "../helpers/derive";
import {
  getOrCreateATAInstruction,
  unwrapSOLInstruction,
  wrapSOLInstruction,
} from "../helpers/token";
import type { DlmmRpc, TokenReserve } from "../types";

export function getTokenAccounts({ lbPair, tokenX, tokenY }: DLMM) {
  return {
    reserveX: lbPair.reserveX,
    reserveY: lbPair.reserveY,
    tokenXMint: lbPair.tokenXMint,
    tokenYMint: lbPair.tokenYMint,
    tokenXProgram: tokenX.owner,
    tokenYProgram: tokenY.owner,
  };
}

export async function getEventAccounts({ programAddress }: DLMM) {
  const [eventAuthority] = await deriveEventAuthority(programAddress);
  return { eventAuthority, program: programAddress };
}

/** The bitmap extension, unless the pair's own bitmap covers the bins. */
export async function getBitmapExtension(
  dlmm: DLMM,
  minBinId: number,
  maxBinId: number,
): Promise<Address | undefined> {
  const needsExtension = [minBinId, maxBinId]
    .map(binIdToBinArrayIndex)
    .some(isOverflowDefaultBinArrayBitmap);
  if (!needsExtension) return undefined;

  const [extension] = await deriveBinArrayBitmapExtension(
    dlmm.pubkey,
    dlmm.programAddress,
  );
  return extension;
}

export function toWritable(address: Address): AccountMeta {
  return { address, role: AccountRole.WRITABLE };
}

export function withRemainingAccounts(
  instruction: Instruction,
  accounts: AccountMeta[],
): Instruction {
  return {
    ...instruction,
    accounts: [...(instruction.accounts ?? []), ...accounts],
  };
}

export interface UserTokens {
  /** The token accounts of `owner`, in the order of `tokens`. */
  userTokens: Address[];
  /** Creates the missing accounts and wraps SOL. */
  preInstructions: Instruction[];
  /** Closes the wrapped SOL account. */
  postInstructions: Instruction[];
}

/** `wrapAmount` is the amount to wrap when the token is SOL. */
export async function prepareUserTokens(
  dlmm: DLMM,
  owner: TransactionSigner,
  tokens: { token: TokenReserve; wrapAmount?: bigint }[],
  payer: TransactionSigner = owner,
): Promise<UserTokens> {
  const accounts = await Promise.all(
    tokens.map(({ token }) =>
      getOrCreateATAInstruction(
        dlmm.rpc,
        token.publicKey,
        owner.address,
        token.owner,
        payer,
      ),
    ),
  );
  const userTokens = accounts.map(({ ataPubKey }) => ataPubKey);
  const preInstructions = accounts.flatMap(({ ix }) => (ix ? [ix] : []));
  const postInstructions: Instruction[] = [];

  const solIndex = tokens.findIndex(
    ({ token }) => token.publicKey === NATIVE_MINT,
  );
  if (solIndex !== -1 && !dlmm.opt?.skipSolWrappingOperation) {
    const { wrapAmount = 0n } = tokens[solIndex];
    if (wrapAmount > 0n) {
      preInstructions.push(
        ...wrapSOLInstruction(owner, userTokens[solIndex], wrapAmount),
      );
    }
    postInstructions.push(await unwrapSOLInstruction(owner));
  }

  return { userTokens, preInstructions, postInstructions };
}

/** The rent-exempt minimum of an account of each size, in lamports. */
export function getRentExemptions(
  rpc: DlmmRpc,
  sizes: number[],
): Promise<Lamports[]> {
  return Promise.all(
    sizes.map((size) =>
      rpc.getMinimumBalanceForRentExemption(BigInt(size)).send(),
    ),
  );
}

export function existingAccount(account: MaybeEncodedAccount): EncodedAccount {
  assertAccountExists(account);
  return account;
}

/** The associated token account of `owner`, with the instruction that creates it if it is missing. */
export async function createAtaIdempotent(
  payer: TransactionSigner,
  owner: Address,
  mint: Address,
  tokenProgram: Address,
) {
  const [ata] = await findAssociatedTokenPda({ mint, owner, tokenProgram });
  const instruction = getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata,
    owner,
    mint,
    tokenProgram,
  });
  return { ata, instruction };
}

/** The token accounts of `owner` for the pair, with the instructions that create them if missing. */
export async function getIdempotentUserTokens(
  { lbPair, tokenX, tokenY }: DLMM,
  owner: Address,
  payer: TransactionSigner,
) {
  const [
    { ata: userTokenX, instruction: createUserTokenXIx },
    { ata: userTokenY, instruction: createUserTokenYIx },
  ] = await Promise.all([
    createAtaIdempotent(payer, owner, lbPair.tokenXMint, tokenX.owner),
    createAtaIdempotent(payer, owner, lbPair.tokenYMint, tokenY.owner),
  ]);
  return { userTokenX, userTokenY, createUserTokenXIx, createUserTokenYIx };
}

export function initializeBinArrayInstruction(
  { pubkey, programAddress }: DLMM,
  { address, index }: { address: Address; index: bigint },
  funder: TransactionSigner,
) {
  return getInitializeBinArrayInstruction(
    { binArray: address, funder, lbPair: pubkey, index },
    { programAddress },
  );
}

export function initializeBitmapExtensionInstruction(
  { pubkey, programAddress }: DLMM,
  binArrayBitmapExtension: Address,
  funder: TransactionSigner,
) {
  return getInitializeBinArrayBitmapExtensionInstruction(
    { binArrayBitmapExtension, funder, lbPair: pubkey },
    { programAddress },
  );
}
