import { address, fetchEncodedAccount } from "@solana/kit";
import { ClockLayout } from "../dlmm/types";
import { createSvmRpc, initializeSVM } from "./helpers";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);

describe("Decode", () => {
  const svm = initializeSVM();
  const rpc = createSvmRpc(svm);

  test("Decode sysvar clock", async () => {
    const currentTime = Math.floor(Date.now() / 1000);
    svm.warpToSlot(100n);

    const clockAccount = await fetchEncodedAccount(rpc, SYSVAR_CLOCK_ADDRESS);
    if (!clockAccount.exists) throw new Error("clock sysvar not found");
    const clock = ClockLayout.decode(clockAccount.data);

    console.log(clock.slot.toString());
    console.log(clock.unixTimestamp.toString());

    const secondDiff = Math.abs(currentTime - Number(clock.unixTimestamp));

    expect(clock.slot).toBeGreaterThan(0n);
    expect(secondDiff).toBeLessThan(30);
  });
});
