import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64Encoder,
  lamports,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type TransactionSigner,
} from "@solana/kit";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import {
  FailedTransactionMetadata,
  LiteSVM,
  type TransactionMetadata,
} from "litesvm";
import { expect } from "vitest";
import { LB_CLMM_PROGRAM_ADDRESS } from "../../generated";
import { LOCAL_ADMIN_KEYPAIR } from "./admin";
import { LAMPORTS_PER_SOL } from "./constants";

const artifactsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../artifacts",
);

export const TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS = address(
  "abcSyangMHdGzUGKhBhKoQzSFdJKUdkPGf5cbXVHpEw",
);

const PRESET_PARAMETER_ADDRESSES = [
  address("DNKX6xbdNRtvuNhdmGwGzwrBh9jkpS248Pfmhh1Qz9x9"),
  address("BYQtcDyv2BoFuf5ghsYDGPA8iX5F4WquK7zCzUsDwJ63"),
];

function loadAccountFixture(svm: LiteSVM, accountAddress: Address) {
  const fixture = JSON.parse(
    fs.readFileSync(path.join(artifactsDir, `${accountAddress}.json`), "utf8"),
  ) as {
    pubkey: string;
    account: {
      lamports: number;
      data: [string, "base64"];
      owner: string;
      executable: boolean;
      space: number;
    };
  };
  const { account } = fixture;
  svm.setAccount({
    address: accountAddress,
    lamports: lamports(BigInt(account.lamports)),
    data: new Uint8Array(getBase64Encoder().encode(account.data[0])),
    programAddress: address(account.owner),
    executable: account.executable,
    space: BigInt(account.space),
  });
}

export function initializeSVM(): LiteSVM {
  const svm = new LiteSVM().withNativeMints();
  svm.addProgramFromFile(
    TOKEN_2022_PROGRAM_ADDRESS,
    path.join(artifactsDir, "token_2022.so"),
  );
  svm.addProgramFromFile(
    LB_CLMM_PROGRAM_ADDRESS,
    path.join(artifactsDir, "lb_clmm.so"),
  );
  svm.addProgramFromFile(
    TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
    path.join(artifactsDir, "transfer_hook_counter.so"),
  );
  for (const presetAddress of PRESET_PARAMETER_ADDRESSES) {
    loadAccountFixture(svm, presetAddress);
  }
  // The clock starts at timestamp 0; the SDK's swap quotes read Date.now().
  const clock = svm.getClock();
  clock.unixTimestamp = BigInt(Math.floor(Date.now() / 1000));
  svm.setClock(clock);
  svm.airdrop(LOCAL_ADMIN_KEYPAIR.address, lamports(100n * LAMPORTS_PER_SOL));
  return svm;
}

export async function createAndFundWallet(
  svm: LiteSVM,
): Promise<KeyPairSigner> {
  const wallet = await generateKeyPairSigner();
  svm.airdrop(wallet.address, lamports(1000n * LAMPORTS_PER_SOL));
  return wallet;
}

/**
 * Sends `instructions` as one v1 transaction, signed by `payer` and by every
 * signer the instructions carry.
 */
export async function sendTransaction(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
): Promise<TransactionMetadata> {
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 0n },
        m,
      ),
    (m) => setTransactionMessageComputeUnitLimit(1_400_000, m),
    (m) =>
      setTransactionMessageLoadedAccountsDataSizeLimit(64 * 1024 * 1024, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const result = svm.sendTransaction(
    await signTransactionMessageWithSigners(message),
  );
  svm.expireBlockhash();

  if (result instanceof FailedTransactionMetadata) {
    throw new Error(result.meta().prettyLogs());
  }
  return result;
}

/**
 * Expects `fn` to throw with a custom program error message containing `hexCode`.
 */
export async function expectProgramError(
  fn: () => Promise<void>,
  hexCode: string,
) {
  let threw = false;
  try {
    await fn();
  } catch (err) {
    threw = true;
    const message = err instanceof Error ? err.message : String(err);
    expect(
      message.includes(hexCode),
      `expected error ${hexCode} but got: ${message}`,
    ).toBe(true);
  }
  expect(threw, "expected transaction to fail but it succeeded").toBe(true);
}

/**
 * Advances the clock forward by the given number of seconds.
 */
export function advanceTimeBy(svm: LiteSVM, seconds: number) {
  const clock = svm.getClock();
  clock.unixTimestamp += BigInt(seconds);
  svm.setClock(clock);
}

/**
 * Advances the slot by `slots`, moving the clock timestamp by 400 ms per slot.
 */
export function advanceSlotsBy(svm: LiteSVM, slots: number) {
  const { slot, unixTimestamp } = svm.getClock();
  svm.warpToSlot(slot + BigInt(slots));
  const clock = svm.getClock();
  clock.unixTimestamp = unixTimestamp + (BigInt(slots) * 400n) / 1000n;
  svm.setClock(clock);
}

/**
 * Warps to `slot` and sets the clock timestamp to `unixTimestamp`.
 */
export function warpTo(svm: LiteSVM, slot: bigint, unixTimestamp: bigint) {
  svm.warpToSlot(slot);
  const clock = svm.getClock();
  clock.unixTimestamp = unixTimestamp;
  svm.setClock(clock);
}
