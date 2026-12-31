import {
  AccountMeta,
  AccountRole,
  Address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import { NATIVE_MINT } from "../constants";
import type { DLMM } from "../dlmm";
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
import type { TokenReserve } from "../types";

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
