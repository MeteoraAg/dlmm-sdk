import {
  fetchEncodedAccount,
  fetchEncodedAccounts,
  generateKeyPairSigner,
  type Address,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { decodeMint } from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
  getExtraAccountMetasForTransferHook,
  getMultipleMintsExtraAccountMetasForTransferHook,
} from "../dlmm/helpers/token_2022";
import {
  createExtraAccountMetaListAndCounter,
  createSvmRpc,
  createToken2022Mint,
  deriveCounter,
  deriveExtraAccountMetaList,
  initializeSVM,
  LOCAL_ADMIN_KEYPAIR,
  TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
} from "./helpers";

const keypair = LOCAL_ADMIN_KEYPAIR;

const BTCKeypair = await generateKeyPairSigner();
const USDCKeypair = await generateKeyPairSigner();

const BTCWithTransferHook: Address = BTCKeypair.address;
const USDCWithTransferFeeAndHook: Address = USDCKeypair.address;

const transferFeeBps = 500; // 5%
const maxFee = BigInt(100_000);

let svm: LiteSVM;
let rpc: Rpc<SolanaRpcApi>;

describe("Token 2022 helper test", () => {
  beforeAll(async () => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);

    await createToken2022Mint(
      svm,
      keypair,
      [
        {
          type: "TransferHook",
          programAddress: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
        },
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: transferFeeBps,
          maximumFee: maxFee,
        },
      ],
      6,
      USDCKeypair,
    ).then(() => {
      return createExtraAccountMetaListAndCounter(
        svm,
        keypair,
        USDCWithTransferFeeAndHook,
      );
    });

    await createToken2022Mint(
      svm,
      keypair,
      [
        {
          type: "TransferHook",
          programAddress: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
        },
      ],
      6,
      BTCKeypair,
    ).then(() => {
      return createExtraAccountMetaListAndCounter(
        svm,
        keypair,
        BTCWithTransferHook,
      );
    });
  });

  it("getExtraAccountMetasForTransferHook return correct accounts", async () => {
    const mintAccount = await fetchEncodedAccount(
      rpc,
      USDCWithTransferFeeAndHook,
    );
    if (!mintAccount.exists) throw new Error("Mint account not found");

    const extraAccountMetas = await getExtraAccountMetasForTransferHook(
      rpc,
      USDCWithTransferFeeAndHook,
      mintAccount,
    );

    const counterPda = await deriveCounter(USDCWithTransferFeeAndHook);

    expect(extraAccountMetas.length).toBe(3);

    const account0 = extraAccountMetas[0].address;
    expect(account0).toBe(counterPda);

    const account1 = extraAccountMetas[1].address;
    expect(account1).toBe(TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS);

    const account2 = extraAccountMetas[2].address;
    expect(account2).toBe(
      await deriveExtraAccountMetaList(USDCWithTransferFeeAndHook),
    );
  });

  it("getMultipleMintsExtraAccountMetasForTransferHook return correct accounts", async () => {
    const [usdcMintAccount, btcMintAccount] = await fetchEncodedAccounts(rpc, [
      USDCWithTransferFeeAndHook,
      BTCWithTransferHook,
    ]);
    if (!usdcMintAccount.exists || !btcMintAccount.exists)
      throw new Error("Mint account not found");

    const multipleMintsExtraAccountMetas =
      await getMultipleMintsExtraAccountMetasForTransferHook(rpc, [
        {
          mintAddress: USDCWithTransferFeeAndHook,
          mintAccountInfo: usdcMintAccount,
        },
        {
          mintAddress: BTCWithTransferHook,
          mintAccountInfo: btcMintAccount,
        },
      ]);

    for (const [mintAddress, accounts] of multipleMintsExtraAccountMetas) {
      expect(accounts.length).toBe(3);
      const mintKey = mintAddress as Address;

      const counterPda = await deriveCounter(mintKey);

      const account0 = accounts[0].address;
      expect(account0).toBe(counterPda);

      const account1 = accounts[1].address;
      expect(account1).toBe(TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS);

      const account2 = accounts[2].address;
      expect(account2).toBe(await deriveExtraAccountMetaList(mintKey));
    }
  });

  it("calculateTransferFeeIncludedAmount return more value than original value", async () => {
    const usdcMintAccount = await fetchEncodedAccount(
      rpc,
      USDCWithTransferFeeAndHook,
    );
    if (!usdcMintAccount.exists) throw new Error("Mint account not found");

    const mint = decodeMint(usdcMintAccount);

    const transferFeeExcludedAmount = 100_000n;

    const transferFeeIncludedAmount = calculateTransferFeeIncludedAmount(
      transferFeeExcludedAmount,
      mint,
      0n,
    ).amount;

    expect(transferFeeIncludedAmount > transferFeeExcludedAmount).toBeTruthy();
  });

  it("calculateTransferFeeExcludedAmount return less value than original value", async () => {
    const usdcMintAccount = await fetchEncodedAccount(
      rpc,
      USDCWithTransferFeeAndHook,
    );
    if (!usdcMintAccount.exists) throw new Error("Mint account not found");

    const mint = decodeMint(usdcMintAccount);

    const transferFeeIncludedAmount = 100_000n;

    const transferFeeExcludedAmount = calculateTransferFeeExcludedAmount(
      transferFeeIncludedAmount,
      mint,
      0n,
    ).amount;

    expect(transferFeeIncludedAmount > transferFeeExcludedAmount).toBeTruthy();
  });
});
