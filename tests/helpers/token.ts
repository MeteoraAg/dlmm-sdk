import {
  assertAccountExists,
  generateKeyPairSigner,
  type AccountMeta,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { getCreateAccountInstruction } from "@solana-program/system";
import {
  extension,
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  getInitializeMint2Instruction,
  getInitializeTransferFeeConfigInstruction,
  getInitializeTransferHookInstruction,
  getMintSize,
  getMintToInstruction,
  getTokenDecoder,
  getTransferCheckedInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import { DECIMALS } from "./constants";
import { sendTransaction } from "./svm";

export type Token2022MintExtension =
  | {
      type: "TransferFeeConfig";
      transferFeeBasisPoints: number;
      maximumFee: bigint;
    }
  | { type: "TransferHook"; programAddress: Address };

function initializeExtension(
  mint: Address,
  authority: Address,
  mintExtension: Token2022MintExtension,
): Instruction {
  switch (mintExtension.type) {
    case "TransferFeeConfig":
      return getInitializeTransferFeeConfigInstruction({
        mint,
        transferFeeConfigAuthority: authority,
        withdrawWithheldAuthority: null,
        transferFeeBasisPoints: mintExtension.transferFeeBasisPoints,
        maximumFee: mintExtension.maximumFee,
      });
    case "TransferHook":
      return getInitializeTransferHookInstruction({
        mint,
        authority,
        programId: mintExtension.programAddress,
      });
  }
}

function toExtension(
  authority: Address,
  mintExtension: Token2022MintExtension,
) {
  switch (mintExtension.type) {
    case "TransferFeeConfig": {
      const fee = {
        epoch: 0n,
        maximumFee: mintExtension.maximumFee,
        transferFeeBasisPoints: mintExtension.transferFeeBasisPoints,
      };
      return extension("TransferFeeConfig", {
        transferFeeConfigAuthority: authority,
        withdrawWithheldAuthority: authority,
        withheldAmount: 0n,
        olderTransferFee: fee,
        newerTransferFee: fee,
      });
    }
    case "TransferHook":
      return extension("TransferHook", {
        authority,
        programId: mintExtension.programAddress,
      });
  }
}

/** An SPL Token mint with `payer` as the mint authority. */
export async function createMint(
  svm: LiteSVM,
  payer: KeyPairSigner,
  decimals: number = DECIMALS,
  mintKeypair?: KeyPairSigner,
): Promise<Address> {
  const mint = mintKeypair ?? (await generateKeyPairSigner());
  const space = getMintSize();
  await sendTransaction(
    svm,
    [
      getCreateAccountInstruction({
        payer,
        newAccount: mint,
        lamports: svm.minimumBalanceForRentExemption(BigInt(space)),
        space,
        programAddress: TOKEN_PROGRAM_ADDRESS,
      }),
      getInitializeMint2Instruction(
        {
          mint: mint.address,
          decimals,
          mintAuthority: payer.address,
          freezeAuthority: null,
        },
        { programAddress: TOKEN_PROGRAM_ADDRESS },
      ),
    ],
    payer,
  );
  return mint.address;
}

/** A Token-2022 mint with `payer` as the mint authority and every extension authority. */
export async function createToken2022Mint(
  svm: LiteSVM,
  payer: KeyPairSigner,
  extensions: Token2022MintExtension[],
  decimals: number = DECIMALS,
  mintKeypair?: KeyPairSigner,
): Promise<Address> {
  const mint = mintKeypair ?? (await generateKeyPairSigner());
  const space = getMintSize(
    extensions.map((item) => toExtension(payer.address, item)),
  );
  await sendTransaction(
    svm,
    [
      getCreateAccountInstruction({
        payer,
        newAccount: mint,
        lamports: svm.minimumBalanceForRentExemption(BigInt(space)),
        space,
        programAddress: TOKEN_2022_PROGRAM_ADDRESS,
      }),
      ...extensions.map((item) =>
        initializeExtension(mint.address, payer.address, item),
      ),
      getInitializeMint2Instruction(
        {
          mint: mint.address,
          decimals,
          mintAuthority: payer.address,
          freezeAuthority: null,
        },
        { programAddress: TOKEN_2022_PROGRAM_ADDRESS },
      ),
    ],
    payer,
  );
  return mint.address;
}

export async function getOrCreateAssociatedTokenAccount(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
  owner: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({ mint, owner, tokenProgram });
  if (svm.getAccount(ata).exists) {
    return ata;
  }

  await sendTransaction(
    svm,
    [
      getCreateAssociatedTokenInstruction({
        payer,
        ata,
        owner,
        mint,
        tokenProgram,
      }),
    ],
    payer,
  );
  return ata;
}

export async function mintTo(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
  mintAuthority: KeyPairSigner,
  toWallet: Address,
  amount: bigint,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<void> {
  const destination = await getOrCreateAssociatedTokenAccount(
    svm,
    payer,
    mint,
    toWallet,
    tokenProgram,
  );
  await sendTransaction(
    svm,
    [
      getMintToInstruction(
        { mint, token: destination, mintAuthority, amount },
        { programAddress: tokenProgram },
      ),
    ],
    payer,
  );
}

/**
 * Transfers `amount` between token accounts with a checked transfer, which Token-2022
 * mints with a transfer fee or hook require. `extraAccountMetas` are appended for a hook.
 */
export async function transfer(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
  source: Address,
  destination: Address,
  authority: KeyPairSigner,
  amount: bigint,
  decimals: number = DECIMALS,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
  extraAccountMetas: AccountMeta[] = [],
): Promise<void> {
  const instruction = getTransferCheckedInstruction(
    { source, mint, destination, authority, amount, decimals },
    { programAddress: tokenProgram },
  );
  await sendTransaction(
    svm,
    [
      {
        ...instruction,
        accounts: [...instruction.accounts, ...extraAccountMetas],
      },
    ],
    payer,
  );
}

export function getTokenAccount(svm: LiteSVM, address: Address) {
  const account = svm.getAccount(address);
  assertAccountExists(account);
  return getTokenDecoder().decode(account.data);
}

/**
 * Returns the token balance of a token account, or 0 if it does not exist.
 */
export function getBalance(svm: LiteSVM, ata: Address): bigint {
  return svm.getAccount(ata).exists ? getTokenAccount(svm, ata).amount : 0n;
}
