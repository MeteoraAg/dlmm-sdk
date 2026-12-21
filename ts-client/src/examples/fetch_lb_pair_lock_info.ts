import { address, createSolanaRpc } from "@solana/kit";
import { DLMM } from "../dlmm";

async function fetchLbPairLockInfoExample() {
  const poolAddress = address("9DiruRpjnAnzhn6ts5HGLouHtJrT1JGsPbXNYCrFz2ad");

  let rpcUrl = process.env.RPC || "https://api.mainnet-beta.solana.com";
  const rpc = createSolanaRpc(rpcUrl);
  const dlmmPool = await DLMM.create(rpc, poolAddress, {
    cluster: "mainnet-beta",
  });

  const lbPairLockInfo = await dlmmPool.getLbPairLockInfo();
  console.log(lbPairLockInfo);
}

fetchLbPairLockInfoExample();
