import {
  address,
  assertAccountExists,
  createSolanaRpc,
  fetchEncodedAccount,
} from "@solana/kit";
import { DLMM } from "../dlmm";
import { IDynamicOracle } from "../dlmm/helpers";
import { Clock, ClockLayout } from "../dlmm/types";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);

const poolAddress = address("5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6");

async function main() {
  const rpcUrl = process.env.RPC || "https://api.mainnet-beta.solana.com";
  const rpc = createSolanaRpc(rpcUrl);
  const dlmmPool = await DLMM.create(rpc, poolAddress, {
    cluster: "mainnet-beta",
  });

  const oracle: IDynamicOracle = await dlmmPool.getOracle();

  // Current on-chain timestamp from clock sysvar
  const clockAccInfo = await fetchEncodedAccount(rpc, SYSVAR_CLOCK_ADDRESS);
  assertAccountExists(clockAccInfo);
  const clock: Clock = ClockLayout.decode(clockAccInfo.data);
  const currentTimestamp = clock.unixTimestamp;

  // Max observable duration
  const maxDuration = oracle.getMaxDuration(currentTimestamp);
  console.log("Max oracle duration (seconds):", maxDuration.toString());

  if (maxDuration === 0n) {
    console.log("Oracle has no observations yet.");
    return;
  }

  // TWAP active bin ID from earliest to now
  const twapActiveId = oracle.getActiveId(currentTimestamp);
  console.log("TWAP active bin ID:", twapActiveId?.value.toString());
  console.log("TWAP duration (seconds):", twapActiveId?.duration.toString());

  // TWAP UI price over the last 10 minutes (or max duration if shorter)
  const tenMinutes = 600n;
  const duration = tenMinutes < maxDuration ? tenMinutes : maxDuration;
  const timePoint0 = currentTimestamp - duration;
  const timePoint1 = currentTimestamp;

  const twapPrice = oracle.getUiPriceByTime(timePoint0, timePoint1);
  if (twapPrice) {
    console.log(
      `TWAP UI price (last ${duration.toString()}s):`,
      twapPrice.value.toString(),
    );
  } else {
    console.log("Not enough oracle data for the requested time range.");
  }

  // Query TWAP for each quarter of the observable window [currentTimestamp - maxDuration, currentTimestamp].
  // To extend the observable window, use dlmmPool.increaseOracleLength(lengthToAdd, funder)
  // to allocate more observation slots. A larger oracle stores more history, enabling TWAP
  // queries over longer time ranges.
  const windowStart = currentTimestamp - maxDuration;
  const windows = 4;
  const quarterDuration = maxDuration / BigInt(windows);

  for (let i = 0; i < windows; i++) {
    const from = windowStart + quarterDuration * BigInt(i);
    const to = windowStart + quarterDuration * BigInt(i + 1);

    const windowPrice = oracle.getUiPriceByTime(from, to);
    if (windowPrice) {
      console.log(
        `Window ${i + 1}/${windows} [${from.toString()} -> ${to.toString()}] (${windowPrice.duration.toString()}s): ${windowPrice.value.toString()}`,
      );
    } else {
      console.log(
        `Window ${i + 1}/${windows} [${from.toString()} -> ${to.toString()}]: insufficient oracle data`,
      );
    }
  }
}

main();
