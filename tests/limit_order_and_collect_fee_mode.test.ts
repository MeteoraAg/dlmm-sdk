import {
  generateKeyPairSigner,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  findAssociatedTokenPda,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { randomInt } from "crypto";
import Decimal from "decimal.js";
import type { LiteSVM } from "litesvm";
import { DLMM } from "../src/dlmm";
import {
  CollectFeeMode,
  ConcreteFunctionType,
  LBCLMM_PROGRAM_IDS,
  NATIVE_MINT,
} from "../src/constants";
import {
  deriveLbPairWithPresetParamWithIndexKey,
  derivePresetParameterWithIndex,
  deriveTokenBadge,
  wrapSOLInstruction,
  type Opt,
} from "../src/helpers";
import { LimitOrderStatus } from "../src/types";
import {
  getInitializePresetParameterInstruction,
  getInitializeTokenBadgeInstruction,
} from "../src/generated";
import { createWhitelistOperator, OperatorPermission } from "./helper";
import {
  createAndFundWallet,
  createExtraAccountMetaListAndCounter,
  createSvmRpc,
  createToken2022Mint,
  getBalance,
  getOrCreateAssociatedTokenAccount,
  initializeSVM,
  LAMPORTS_PER_SOL,
  LOCAL_ADMIN_KEYPAIR,
  mintTo,
  sendTransaction,
  TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
} from "./helpers";

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

const adminKeypair = LOCAL_ADMIN_KEYPAIR;

let svm: LiteSVM;
let rpc: ReturnType<typeof createSvmRpc>;
let operatorKeypair: KeyPairSigner;

const btcDecimal = 9;
const solDecimal = 9;

const BTCKeypair = await generateKeyPairSigner();

const BTC2022 = BTCKeypair.address;
const SOL = NATIVE_MINT;

const transferFeeBps = 100;
const maxFee = BigInt(100_000) * BigInt(10 ** btcDecimal);

let pairKeyCollectFeeInput: Address;
let pairKeyCollectFeeY: Address;

const programAddress = LBCLMM_PROGRAM_IDS["localhost"];

const opt: Opt = {
  cluster: "localhost",
  skipSolWrappingOperation: true,
};

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

/** Convert raw bigint amount to UI-scale Decimal. */
function toUi(amount: bigint, decimals: number): Decimal {
  return new Decimal(amount.toString()).div(new Decimal(10).pow(decimals));
}

/** UI-scaled results from a single swap. */
interface SwapResult {
  outAmount: Decimal;
  fee: Decimal;
  protocolFee: Decimal;
}

/** Execute a swap: refetch state, quote, swap, return UI-scaled results. */
async function executeSwap(
  pair: DLMM,
  swapForY: boolean,
  rawSwapAmount: bigint,
  inToken: Address,
  outToken: Address,
  user: KeyPairSigner,
  uiDecimals: number,
): Promise<SwapResult> {
  await pair.refetchStates();
  const binArrays = await pair.getBinArrayForSwap(swapForY);

  const quote = await pair.swapQuote(rawSwapAmount, swapForY, 0, binArrays);

  const swapTx = await pair.swap({
    inToken,
    outToken,
    inAmount: quote.consumedInAmount,
    minOutAmount: quote.minOutAmount,
    lbPair: pair.pubkey,
    user,
    binArraysPubkey: binArrays.map((b) => b.publicKey),
  });

  await sendTransaction(svm, swapTx.instructions, user);

  return {
    outAmount: toUi(quote.outAmount, uiDecimals),
    fee: toUi(quote.fee, uiDecimals),
    protocolFee: toUi(quote.protocolFee, uiDecimals),
  };
}

/** Sum two SwapResults into cumulative totals. */
function accumulate(a: SwapResult, b: SwapResult): SwapResult {
  return {
    outAmount: a.outAmount.add(b.outAmount),
    fee: a.fee.add(b.fee),
    protocolFee: a.protocolFee.add(b.protocolFee),
  };
}

/** Get user ATAs for a pair's X and Y tokens. */
async function getUserAtas(pair: DLMM, user: Address) {
  const [userXAta] = await findAssociatedTokenPda({
    mint: pair.tokenX.mint.address,
    owner: user,
    tokenProgram: pair.tokenX.owner,
  });
  const [userYAta] = await findAssociatedTokenPda({
    mint: pair.tokenY.mint.address,
    owner: user,
    tokenProgram: pair.tokenY.owner,
  });
  return { userXAta, userYAta };
}

/** Assert that a bin in limit order data has the expected status. */
function assertBinStatus(
  limitOrderData: any,
  binId: number,
  expectedStatus: LimitOrderStatus,
) {
  const bin = limitOrderData.limitOrderBinData.find(
    (b: any) => b.binId == binId,
  );
  expect(bin.status).toBe(expectedStatus);
}

/** Assert withdrawn token deltas match the limit order's withdrawable amounts. */
async function assertWithdrawableAmounts(
  pair: DLMM,
  user: Address,
  beforeX: bigint,
  beforeY: bigint,
  limitOrderData: any,
) {
  const { userXAta, userYAta } = await getUserAtas(pair, user);

  const afterX = getBalance(svm, userXAta);
  const afterY = getBalance(svm, userYAta);

  const uiDeltaX = toUi(afterX - beforeX, btcDecimal);
  const uiDeltaY = toUi(afterY - beforeY, solDecimal);

  expect(uiDeltaX.toString()).toBe(
    limitOrderData.transferFeeExcludedWithdrawableAmountX,
  );
  expect(uiDeltaY.toString()).toBe(
    limitOrderData.transferFeeExcludedWithdrawableAmountY,
  );
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("Limit order, collect fee mode", () => {
  // Token setup
  beforeAll(async () => {
    svm = initializeSVM();
    rpc = createSvmRpc(svm);
    operatorKeypair = await createAndFundWallet(svm);
    svm.airdrop(adminKeypair.address, lamports(200n * LAMPORTS_PER_SOL));

    const userWsolAccount = await getOrCreateAssociatedTokenAccount(
      svm,
      adminKeypair,
      SOL,
      adminKeypair.address,
    );

    const wrapSolIx = wrapSOLInstruction(
      adminKeypair,
      userWsolAccount,
      BigInt(100) * BigInt(10 ** solDecimal),
    );

    await sendTransaction(svm, wrapSolIx, adminKeypair);

    await createToken2022Mint(
      svm,
      adminKeypair,
      [
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: transferFeeBps,
          maximumFee: maxFee,
        },
        {
          type: "TransferHook",
          programAddress: TRANSFER_HOOK_COUNTER_PROGRAM_ADDRESS,
        },
      ],
      btcDecimal,
      BTCKeypair,
    );

    await createExtraAccountMetaListAndCounter(svm, adminKeypair, BTC2022);

    await mintTo(
      svm,
      adminKeypair,
      BTC2022,
      adminKeypair,
      adminKeypair.address,
      BigInt(1_000_000_000) * BigInt(10 ** btcDecimal),
      TOKEN_2022_PROGRAM_ADDRESS,
    );
  });

  // DLMM setup
  beforeAll(async () => {
    const operatorPda = await createWhitelistOperator(
      svm,
      adminKeypair,
      operatorKeypair.address,
      [
        OperatorPermission.InitializePresetParameter,
        OperatorPermission.InitializeTokenBadge,
      ],
      programAddress,
    );

    const [btcTokenBadge] = await deriveTokenBadge(BTC2022, programAddress);
    const btcTokenBadgeAccount = svm.getAccount(btcTokenBadge);

    if (!btcTokenBadgeAccount.exists) {
      const initBtcTokenBadgeIx = getInitializeTokenBadgeInstruction(
        {
          tokenBadge: btcTokenBadge,
          signer: operatorKeypair,
          systemProgram: SYSTEM_PROGRAM_ADDRESS,
          tokenMint: BTC2022,
          operator: operatorPda,
          payer: operatorKeypair,
        },
        { programAddress },
      );

      await sendTransaction(svm, [initBtcTokenBadgeIx], operatorKeypair);
    }

    for (const collectFeeMode of [
      CollectFeeMode.InputOnly,
      CollectFeeMode.OnlyY,
    ]) {
      const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc, opt);
      const idx =
        presetParameter2.length + randomInt(1000) + Number(collectFeeMode);

      const [presetParameter] = await derivePresetParameterWithIndex(
        idx,
        programAddress,
      );

      const initPresetParamIx = getInitializePresetParameterInstruction(
        {
          ix: {
            index: idx,
            binStep: 10,
            baseFactor: 10_000,
            concreteFunctionType: ConcreteFunctionType.LimitOrder,
            filterPeriod: 30,
            decayPeriod: 600,
            reductionFactor: 5000,
            variableFeeControl: 40000,
            protocolShare: 0,
            maxVolatilityAccumulator: 350000,
            baseFeePowerFactor: 1,
            collectFeeMode: Number(collectFeeMode),
          },
          presetParameter,
          signer: operatorKeypair,
          systemProgram: SYSTEM_PROGRAM_ADDRESS,
          operator: operatorPda,
          payer: operatorKeypair,
        },
        { programAddress },
      );

      await sendTransaction(svm, [initPresetParamIx], operatorKeypair);

      const activeId = 0;

      const createLbPair2Tx = await DLMM.createLbPair2(
        rpc,
        adminKeypair,
        BTC2022,
        SOL,
        presetParameter,
        activeId,
        opt,
      );

      await sendTransaction(svm, createLbPair2Tx.instructions, adminKeypair);

      switch (collectFeeMode) {
        case CollectFeeMode.InputOnly:
          [pairKeyCollectFeeInput] =
            await deriveLbPairWithPresetParamWithIndexKey(
              presetParameter,
              BTC2022,
              SOL,
              programAddress,
            );
          break;
        case CollectFeeMode.OnlyY:
          [pairKeyCollectFeeY] = await deriveLbPairWithPresetParamWithIndexKey(
            presetParameter,
            BTC2022,
            SOL,
            programAddress,
          );
          break;
      }
    }
  });

  // -------------------------------------------------------------------------
  // Tests
  // -------------------------------------------------------------------------

  describe("Full flow", () => {
    it("Happy path limit order collect fee only Y", async () => {
      const pair = await DLMM.create(rpc, pairKeyCollectFeeY, opt);
      const limitOrderKeypair = await generateKeyPairSigner();

      const depositUiAmount = 5n;
      const rawDeposit = depositUiAmount * BigInt(10 ** solDecimal);
      const id0 = pair.lbPair.activeId - 1;
      const id1 = pair.lbPair.activeId;

      // 1. Place limit order (bid side)
      const placeTx = await pair.placeLimitOrder({
        owner: adminKeypair.address,
        sender: adminKeypair,
        payer: adminKeypair,
        limitOrder: limitOrderKeypair,
        params: {
          isAskSide: false,
          relativeBin: null,
          bins: [
            { id: id0, amount: rawDeposit },
            { id: id1, amount: rawDeposit },
          ],
        },
      });

      await sendTransaction(svm, placeTx.instructions, adminKeypair);

      let limitOrders = await pair.getLimitOrderByUserAndLbPair(
        adminKeypair.address,
      );
      expect(limitOrders.length).toBe(1);

      // 2. First swap: active bin partial fill (X -> Y)
      const swap1 = await executeSwap(
        pair,
        true,
        depositUiAmount * BigInt(10 ** btcDecimal),
        pair.tokenX.mint.address,
        pair.tokenY.mint.address,
        adminKeypair,
        solDecimal,
      );

      let loData = (await pair.getLimitOrder(limitOrderKeypair.address))
        .limitOrderData;

      expect(swap1.fee.toString()).toBe(loData.totalFeeAmountY);
      expect(
        swap1.outAmount.add(swap1.protocolFee).add(swap1.fee).toString(),
      ).toBe(loData.totalFilledAmountY);
      assertBinStatus(loData, id1, LimitOrderStatus.PartialFilled);

      // 3. Second swap: active bin fulfilled, next bin partial fill
      const swap2 = await executeSwap(
        pair,
        true,
        depositUiAmount * BigInt(10 ** btcDecimal),
        pair.tokenX.mint.address,
        pair.tokenY.mint.address,
        adminKeypair,
        solDecimal,
      );

      loData = (await pair.getLimitOrder(limitOrderKeypair.address))
        .limitOrderData;

      const cumulative = accumulate(swap1, swap2);

      expect(cumulative.fee.toString()).toBe(loData.totalFeeAmountY);
      expect(
        cumulative.outAmount
          .add(cumulative.protocolFee)
          .add(cumulative.fee)
          .toString(),
      ).toBe(loData.totalFilledAmountY);
      assertBinStatus(loData, id1, LimitOrderStatus.Fulfilled);
      assertBinStatus(loData, id0, LimitOrderStatus.PartialFilled);

      // 4. Cancel and verify withdrawal
      const { userXAta, userYAta } = await getUserAtas(
        pair,
        adminKeypair.address,
      );
      const beforeX = getBalance(svm, userXAta);
      const beforeY = getBalance(svm, userYAta);

      await pair.refetchStates();

      const cancelTx = await pair.cancelLimitOrder({
        limitOrderPubkey: limitOrderKeypair.address,
        owner: adminKeypair,
        rentReceiver: adminKeypair.address,
        binIds: [id0, id1],
      });

      await sendTransaction(svm, cancelTx.instructions, adminKeypair);

      limitOrders = await pair.getLimitOrderByUserAndLbPair(
        adminKeypair.address,
      );
      expect(limitOrders.length).toBe(0);

      await assertWithdrawableAmounts(
        pair,
        adminKeypair.address,
        beforeX,
        beforeY,
        loData,
      );
    });

    it("Happy path limit order collect fee only input", async () => {
      const pair = await DLMM.create(rpc, pairKeyCollectFeeInput, opt);
      const limitOrderKeypair = await generateKeyPairSigner();

      const depositUiAmount = 5n;
      const rawDeposit = depositUiAmount * BigInt(10 ** btcDecimal);
      const id0 = pair.lbPair.activeId;
      const id1 = pair.lbPair.activeId + 1;

      // 1. Place limit order (ask side)
      const placeTx = await pair.placeLimitOrder({
        owner: adminKeypair.address,
        sender: adminKeypair,
        payer: adminKeypair,
        limitOrder: limitOrderKeypair,
        params: {
          isAskSide: true,
          relativeBin: null,
          bins: [
            { id: id0, amount: rawDeposit },
            { id: id1, amount: rawDeposit },
          ],
        },
      });

      await sendTransaction(svm, placeTx.instructions, adminKeypair);

      let limitOrders = await pair.getLimitOrderByUserAndLbPair(
        adminKeypair.address,
      );
      expect(limitOrders.length).toBe(1);

      // 2. First swap: active bin partial fill (Y -> X)
      const swap1 = await executeSwap(
        pair,
        false,
        depositUiAmount * BigInt(10 ** solDecimal),
        pair.tokenY.mint.address,
        pair.tokenX.mint.address,
        adminKeypair,
        solDecimal,
      );

      let loData = (await pair.getLimitOrder(limitOrderKeypair.address))
        .limitOrderData;

      // Fee tracked in Y (input side)
      expect(swap1.fee.toString()).toBe(loData.totalFeeAmountY);
      // outAmount < totalFilledAmountX due to transfer fee on token2022 X
      expect(
        swap1.outAmount.lessThan(new Decimal(loData.totalFilledAmountX)),
      ).toBeTruthy();
      assertBinStatus(loData, id0, LimitOrderStatus.PartialFilled);

      // 3. Second swap: active bin fulfilled, next bin partial fill
      const swap2 = await executeSwap(
        pair,
        false,
        depositUiAmount * BigInt(10 ** solDecimal),
        pair.tokenY.mint.address,
        pair.tokenX.mint.address,
        adminKeypair,
        solDecimal,
      );

      loData = (await pair.getLimitOrder(limitOrderKeypair.address))
        .limitOrderData;

      const cumulative = accumulate(swap1, swap2);

      // Fee tracked in Y
      expect(cumulative.fee.toString()).toBe(loData.totalFeeAmountY);
      // Cumulative out < totalFilledAmountX due to transfer fee
      expect(
        cumulative.outAmount.lt(new Decimal(loData.totalFilledAmountX)),
      ).toBeTruthy();
      assertBinStatus(loData, id0, LimitOrderStatus.Fulfilled);
      assertBinStatus(loData, id1, LimitOrderStatus.PartialFilled);

      // 4. Cancel and verify withdrawal
      const { userXAta, userYAta } = await getUserAtas(
        pair,
        adminKeypair.address,
      );
      const beforeX = getBalance(svm, userXAta);
      const beforeY = getBalance(svm, userYAta);

      await pair.refetchStates();

      const cancelTx = await pair.cancelLimitOrder({
        limitOrderPubkey: limitOrderKeypair.address,
        owner: adminKeypair,
        rentReceiver: adminKeypair.address,
        binIds: [id0, id1],
      });

      await sendTransaction(svm, cancelTx.instructions, adminKeypair);

      limitOrders = await pair.getLimitOrderByUserAndLbPair(
        adminKeypair.address,
      );
      expect(limitOrders.length).toBe(0);

      await assertWithdrawableAmounts(
        pair,
        adminKeypair.address,
        beforeX,
        beforeY,
        loData,
      );
    });

    it("Cancels bins given in descending order", async () => {
      const pair = await DLMM.create(rpc, pairKeyCollectFeeInput, opt);
      const limitOrderKeypair = await generateKeyPairSigner();
      const binIds = [-2, -1, 0].map((offset) => pair.lbPair.activeId + offset);

      const placeTx = await pair.placeLimitOrder({
        owner: adminKeypair.address,
        sender: adminKeypair,
        payer: adminKeypair,
        limitOrder: limitOrderKeypair,
        params: {
          isAskSide: false,
          relativeBin: null,
          bins: binIds.map((id) => ({ id, amount: 10n ** 8n })),
        },
      });
      await sendTransaction(svm, placeTx.instructions, adminKeypair);

      const cancelTx = await pair.cancelLimitOrder({
        limitOrderPubkey: limitOrderKeypair.address,
        owner: adminKeypair,
        rentReceiver: adminKeypair.address,
        binIds: [...binIds].reverse(),
      });
      await sendTransaction(svm, cancelTx.instructions, adminKeypair);

      expect(svm.getAccount(limitOrderKeypair.address).exists).toBe(false);
    });
  });
});
