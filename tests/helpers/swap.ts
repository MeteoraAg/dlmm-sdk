import type { TransactionSigner } from "@solana/kit";
import type { LiteSVM } from "litesvm";
import { DLMM } from "../../src/dlmm";
import { sendTransaction } from "./svm";

export async function swap(
  svm: LiteSVM,
  swapForY: boolean,
  inAmount: bigint,
  dlmm: DLMM,
  keypair: TransactionSigner,
) {
  await dlmm.refetchStates();
  const inToken = swapForY ? dlmm.lbPair.tokenXMint : dlmm.lbPair.tokenYMint;
  const outToken = swapForY ? dlmm.lbPair.tokenYMint : dlmm.lbPair.tokenXMint;
  const binArrays = await dlmm.getBinArrayForSwap(swapForY);
  const { consumedInAmount } = await dlmm.swapQuote(
    inAmount,
    swapForY,
    0,
    binArrays,
    true,
  );
  const swapTx = await dlmm.swap({
    lbPair: dlmm.pubkey,
    inToken,
    outToken,
    inAmount: consumedInAmount,
    minOutAmount: 0n,
    binArraysPubkey: binArrays.map((binArray) => binArray.publicKey),
    user: keypair,
  });
  await sendTransaction(svm, swapTx.instructions, keypair);
}
