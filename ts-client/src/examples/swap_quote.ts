import { address, createSolanaRpc, type Address } from "@solana/kit";
import { DLMM } from "../dlmm";

async function swapQuote(
  poolAddress: Address,
  swapAmount: bigint,
  swapYtoX: boolean,
  isPartialFill: boolean,
  maxExtraBinArrays: number = 0
) {
  let rpcUrl = "https://api.mainnet-beta.solana.com";
  const rpc = createSolanaRpc(rpcUrl);
  const dlmmPool = await DLMM.create(rpc, poolAddress, {
    cluster: "mainnet-beta",
  });

  const binArrays = await dlmmPool.getBinArrayForSwap(swapYtoX);

  const swapQuote = dlmmPool.swapQuote(
    swapAmount,
    swapYtoX,
    10,
    binArrays,
    isPartialFill,
    maxExtraBinArrays
  );
  console.log("🚀 ~ swapQuote:", swapQuote);
  console.log(
    "consumedInAmount: %s, outAmount: %s",
    swapQuote.consumedInAmount.toString(),
    swapQuote.outAmount.toString()
  );
}

async function main() {
  await swapQuote(
    address("5BKxfWMbmYBAEWvyPZS9esPducUba9GqyMjtLCfbaqyF"),
    BigInt(5_000 * 10 ** 6),
    true,
    false,
    3
  );
}

main();
