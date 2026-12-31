import {
  AccountRole,
  address,
  fetchEncodedAccount,
  generateKeyPairSigner,
} from "@solana/kit";
import { ClockLayout } from "../src/types";
import {
  getClaimProtocolFee2Instruction,
  getGoToABinInstruction,
  LB_CLMM_PROGRAM_ADDRESS,
  parseGoToABinInstruction,
} from "../src/generated";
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

  test.each([
    ["the default program address", LB_CLMM_PROGRAM_ADDRESS],
    ["another program address", SYSVAR_CLOCK_ADDRESS],
  ])("Parse an absent optional account with %s", async (_, programAddress) => {
    const [lbPair, fromBinArray, eventAuthority] = (
      await Promise.all(Array.from({ length: 3 }, generateKeyPairSigner))
    ).map((signer) => signer.address);
    const { accounts } = parseGoToABinInstruction(
      getGoToABinInstruction(
        {
          lbPair,
          fromBinArray,
          eventAuthority,
          program: programAddress,
          binId: 0,
        },
        { programAddress },
      ),
    );

    expect(accounts.fromBinArray?.address).toBe(fromBinArray);
    expect(accounts.toBinArray).toBeUndefined();
  });

  test("The signer of claim protocol fee 2 signs", async () => {
    const [address1, address2] = (
      await Promise.all(Array.from({ length: 2 }, generateKeyPairSigner))
    ).map((signer) => signer.address);
    const signer = await generateKeyPairSigner();
    const instruction = getClaimProtocolFee2Instruction({
      receiverTokenAccount: address1,
      tokenXMint: address1,
      tokenYMint: address1,
      tokenXProgram: address2,
      tokenYProgram: address2,
      lbPair: address1,
      reserveX: address1,
      reserveY: address1,
      signer,
      maxAmount: 1n,
      remainingAccountsInfo: { slices: [] },
    });

    expect(instruction.accounts.at(-1)?.role).toBe(AccountRole.READONLY_SIGNER);
  });
});
