import { generateKeyPairSigner, type Address } from "@solana/kit";
import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import { LBCLMM_PROGRAM_IDS } from "../dlmm/constants";
import { deriveCustomizablePermissionlessLbPair } from "../dlmm/helpers";
import { DLMM } from "../dlmm/index";
import { ActivationType } from "../dlmm/types";
import {
  createMint,
  createSvmRpc,
  getBalance,
  getOrCreateAssociatedTokenAccount,
  initializeSVM,
  LOCAL_ADMIN_KEYPAIR,
  mintTo,
  sendTransaction,
} from "./helpers";

const owner = LOCAL_ADMIN_KEYPAIR;
const programAddress = LBCLMM_PROGRAM_IDS["localhost"];

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;

beforeAll(() => {
  svm = initializeSVM();
  rpc = createSvmRpc(svm);
});

describe("Single Bin Seed Liquidity Test", () => {
  describe("TokenX decimals < TokenY decimals", () => {
    let baseKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    let positionOwnerKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;
    let feeOwnerKeypair: Awaited<ReturnType<typeof generateKeyPairSigner>>;

    const wenDecimal = 5;
    const usdcDecimal = 6;
    const feeBps = 500;
    const initialPrice = 0.000001;
    const binStep = 100;
    const wenSeedAmount = BigInt(200_000 * 10 ** wenDecimal);

    let WEN: Address;
    let USDC: Address;
    let userWEN: Address;
    let userUSDC: Address;
    let pairKey: Address;
    let pair: DLMM;
    let positionOwnerTokenX: Address;

    const initialPricePerLamport = DLMM.getPricePerLamport(
      wenDecimal,
      usdcDecimal,
      initialPrice,
    );
    const binId = DLMM.getBinIdFromPrice(
      initialPricePerLamport,
      binStep,
      false,
    );

    beforeAll(async () => {
      baseKeypair = await generateKeyPairSigner();
      positionOwnerKeypair = await generateKeyPairSigner();
      feeOwnerKeypair = await generateKeyPairSigner();

      WEN = await createMint(svm, owner, wenDecimal);

      USDC = await createMint(svm, owner, usdcDecimal);

      userWEN = await getOrCreateAssociatedTokenAccount(
        svm,
        owner,
        WEN,
        owner.address,
      );

      userUSDC = await getOrCreateAssociatedTokenAccount(
        svm,
        owner,
        USDC,
        owner.address,
      );

      await mintTo(svm, owner, WEN, owner, owner.address, wenSeedAmount + 1n);

      await mintTo(
        svm,
        owner,
        USDC,
        owner,
        owner.address,
        1_000_000_000n * 10n ** BigInt(usdcDecimal),
      );

      const slot = svm.getClock().slot;
      const activationPoint = slot + 100n;

      const rawTx = await DLMM.createCustomizablePermissionlessLbPair(
        rpc,
        binStep,
        WEN,
        USDC,
        binId,
        feeBps,
        ActivationType.Slot,
        false, // No alpha vault. Set to true the program will deterministically whitelist the alpha vault to swap before the pool start trading. Check: https://github.com/MeteoraAg/alpha-vault-sdk initialize{Prorata|Fcfs}Vault method to create the alpha vault.
        owner,
        activationPoint,
        false,
        null,
        null,
        {
          cluster: "localhost",
        },
      );

      await sendTransaction(svm, rawTx.instructions, owner).catch((e) => {
        console.error(e);
        throw e;
      });

      [pairKey] = await deriveCustomizablePermissionlessLbPair(
        WEN,
        USDC,
        programAddress,
      );

      pair = await DLMM.create(rpc, pairKey, {
        cluster: "localhost",
      });

      [positionOwnerTokenX] = await findAssociatedTokenPda({
        mint: WEN,
        owner: positionOwnerKeypair.address,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      });
    });

    it("seed liquidity single bin", async () => {
      const { instructions } = await pair.seedLiquiditySingleBin(
        owner,
        baseKeypair,
        wenSeedAmount,
        initialPrice,
        true,
        positionOwnerKeypair.address,
        feeOwnerKeypair.address,
        owner,
        0n,
        true,
      );

      const beforeTokenXBalance = getBalance(svm, userWEN);

      await sendTransaction(svm, instructions, owner).catch((e) => {
        console.error(e);
      });

      const afterTokenXBalance = getBalance(svm, userWEN);

      const actualDepositedAmount = beforeTokenXBalance - afterTokenXBalance;
      expect(actualDepositedAmount.toString()).toEqual(
        // 1 prove token was sent to positionOwnerTokenX
        (wenSeedAmount + 1n).toString(),
      );
    });
  });
});
