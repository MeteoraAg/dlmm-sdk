import {
  address,
  appendTransactionMessageInstructions,
  assertAccountExists,
  assertIsTransactionWithBlockhashLifetime,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  fetchEncodedAccount,
  generateKeyPairSigner,
  getAddressDecoder,
  getArrayDecoder,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getU32Encoder,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
  type TransactionSigner,
} from "@solana/kit";
import { DLMM } from "../dlmm";
import { BinLiquidity, LbPosition, StrategyType } from "../dlmm/types";

const RPC = process.env.RPC || "https://api.devnet.solana.com";
const rpc = createSolanaRpc(RPC);
const rpcSubscriptions = createSolanaRpcSubscriptions(
  RPC.replace(/^http/, "ws")
);
const sendAndConfirm = sendAndConfirmTransactionFactory({
  rpc,
  rpcSubscriptions,
});

const poolAddress = address("3W2HKgUa96Z69zzG3LK1g8KdcRAWzAttiLiHfYnKuPw5");

// Max compute unit limit, the SDK does not set one
const setComputeUnitLimitIx = (): Instruction => ({
  programAddress: address("ComputeBudget111111111111111111111111111111"),
  data: new Uint8Array([2, ...getU32Encoder().encode(1_400_000)]),
});

async function sendAndConfirmTransaction(
  instructions: Instruction[],
  config?: { skipPreflight?: boolean; preflightCommitment?: "confirmed" }
) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(user, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) =>
      appendTransactionMessageInstructions(
        [setComputeUnitLimitIx(), ...instructions],
        m
      )
  );
  const transaction = await signTransactionMessageWithSigners(message);
  assertIsTransactionWithBlockhashLifetime(transaction);
  await sendAndConfirm(transaction, { commitment: "confirmed", ...config });
  return getSignatureFromTransaction(transaction);
}

let user: KeyPairSigner;

/** Utils */
export interface ParsedClockState {
  info: {
    epoch: number;
    epochStartTimestamp: number;
    leaderScheduleEpoch: number;
    slot: number;
    unixTimestamp: number;
  };
  type: string;
  program: string;
  space: number;
}

let activeBin: BinLiquidity;
let userPositions: LbPosition[] = [];

let newBalancePosition: KeyPairSigner;
let newImbalancePosition: KeyPairSigner;
let newOneSidePosition: KeyPairSigner;

async function getActiveBin(dlmmPool: DLMM) {
  // Get pool state
  activeBin = await dlmmPool.getActiveBin();
  console.log("🚀 ~ activeBin:", activeBin);
}

// To create a balance deposit position
async function createBalancePosition(dlmmPool: DLMM) {
  const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
  const minBinId = activeBin.binId - TOTAL_RANGE_INTERVAL;
  const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL;

  const activeBinPricePerToken = dlmmPool.fromPricePerLamport(
    Number(activeBin.price)
  );
  const totalXAmount = 100n;
  const totalYAmount =
    totalXAmount * BigInt(Math.floor(Number(activeBinPricePerToken)));

  // Create Position
  const createPositionTx =
    await dlmmPool.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: newBalancePosition,
      user,
      totalXAmount,
      totalYAmount,
      strategy: {
        maxBinId,
        minBinId,
        strategyType: StrategyType.Spot,
      },
    });

  try {
    const createBalancePositionTxHash = await sendAndConfirmTransaction(
      createPositionTx.instructions
    );
    console.log(
      "🚀 ~ createBalancePositionTxHash:",
      createBalancePositionTxHash
    );
  } catch (error) {
    console.log("🚀 ~ error:", error);
  }
}

async function createImbalancePosition(dlmmPool: DLMM) {
  const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
  const minBinId = activeBin.binId - TOTAL_RANGE_INTERVAL;
  const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL;

  const totalXAmount = 100n;
  const totalYAmount = 50n;

  // Create Position
  const createPositionTx =
    await dlmmPool.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: newImbalancePosition,
      user,
      totalXAmount,
      totalYAmount,
      strategy: {
        maxBinId,
        minBinId,
        strategyType: StrategyType.Spot,
      },
    });

  try {
    const createImbalancePositionTxHash = await sendAndConfirmTransaction(
      createPositionTx.instructions
    );
    console.log(
      "🚀 ~ createImbalancePositionTxHash:",
      createImbalancePositionTxHash
    );
  } catch (error) {
    console.log("🚀 ~ error:", error);
  }
}

async function createOneSidePosition(dlmmPool: DLMM) {
  const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
  const minBinId = activeBin.binId;
  const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL * 2;

  const totalXAmount = 100n;
  const totalYAmount = 0n;

  // Create Position
  const createPositionTx =
    await dlmmPool.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: newOneSidePosition,
      user,
      totalXAmount,
      totalYAmount,
      strategy: {
        maxBinId,
        minBinId,
        strategyType: StrategyType.Spot,
      },
    });

  try {
    const createOneSidePositionTxHash = await sendAndConfirmTransaction(
      createPositionTx.instructions
    );
    console.log(
      "🚀 ~ createOneSidePositionTxHash:",
      createOneSidePositionTxHash
    );
  } catch (error) {
    console.log("🚀 ~ error:", error);
  }
}

async function getPositionsState(dlmmPool: DLMM) {
  // Get position state
  const positionsState = await dlmmPool.getPositionsByUserAndLbPair(
    user.address
  );

  userPositions = positionsState.userPositions;
  console.log("🚀 ~ userPositions:", userPositions);
}

async function addLiquidityToExistingPosition(dlmmPool: DLMM) {
  const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
  const minBinId = activeBin.binId - TOTAL_RANGE_INTERVAL;
  const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL;

  const activeBinPricePerToken = dlmmPool.fromPricePerLamport(
    Number(activeBin.price)
  );
  const totalXAmount = 100n;
  const totalYAmount =
    totalXAmount * BigInt(Math.floor(Number(activeBinPricePerToken)));

  // Add Liquidity to existing position
  const addLiquidityTx = await dlmmPool.addLiquidityByStrategy({
    positionPubKey: newBalancePosition.address,
    user,
    totalXAmount,
    totalYAmount,
    strategy: {
      maxBinId,
      minBinId,
      strategyType: StrategyType.Spot,
    },
  });

  try {
    const addLiquidityTxHash = await sendAndConfirmTransaction(
      addLiquidityTx.instructions
    );
    console.log("🚀 ~ addLiquidityTxHash:", addLiquidityTxHash);
  } catch (error) {
    console.log("🚀 ~ error:", error);
  }
}

async function removePositionLiquidity(dlmmPool: DLMM) {
  // Remove Liquidity
  const removeLiquidityTxs = (
    await Promise.all(
      userPositions.map(({ publicKey, positionData }) => {
        const binIdsToRemove = positionData.positionBinData.map(
          (bin) => bin.binId
        );
        return dlmmPool.removeLiquidity({
          position: publicKey,
          user,
          fromBinId: binIdsToRemove[0],
          toBinId: binIdsToRemove[binIdsToRemove.length - 1],
          bps: 100 * 100,
          shouldClaimAndClose: true, // should claim swap fee and close position together
        });
      })
    )
  ).flat();

  try {
    for (let tx of removeLiquidityTxs) {
      const removeBalanceLiquidityTxHash = await sendAndConfirmTransaction(
        tx.instructions,
        { skipPreflight: false, preflightCommitment: "confirmed" }
      );
      console.log(
        "🚀 ~ removeBalanceLiquidityTxHash:",
        removeBalanceLiquidityTxHash
      );
    }
  } catch (error) {
    console.log("🚀 ~ error:", error);
  }
}

async function swap(dlmmPool: DLMM) {
  const swapAmount = 100n;
  // Swap quote
  const swapYtoX = true;
  const binArrays = await dlmmPool.getBinArrayForSwap(swapYtoX);

  const swapQuote = await dlmmPool.swapQuote(
    swapAmount,
    swapYtoX,
    10,
    binArrays
  );

  console.log("🚀 ~ swapQuote:", swapQuote);

  const [inToken, outToken] = swapYtoX
    ? [dlmmPool.tokenY.publicKey, dlmmPool.tokenX.publicKey]
    : [dlmmPool.tokenX.publicKey, dlmmPool.tokenY.publicKey];

  // Swap
  const swapTx = await dlmmPool.swap({
    inToken,
    binArraysPubkey: swapQuote.binArraysPubkey,
    inAmount: swapAmount,
    lbPair: dlmmPool.pubkey,
    user,
    minOutAmount: swapQuote.minOutAmount,
    outToken,
  });

  try {
    const swapTxHash = await sendAndConfirmTransaction(swapTx.instructions);
    console.log("🚀 ~ swapTxHash:", swapTxHash);
  } catch (error) {
    console.log("🚀 ~ error:", error);
  }
}

const positionKeypairGenerator = async (count: number) => {
  const keypairs = [];
  for (let i = 0; i < count; i++) {
    keypairs.push(await generateKeyPairSigner());
  }
  return keypairs;
};

async function initializePositionAndAddLiquidityByStrategyParallelExecution(
  dlmm: DLMM
) {
  // Deposit bid side 400 bins
  const minBinId = dlmm.lbPair.activeId - 401;
  const maxBinId = dlmm.lbPair.activeId - 1;

  const amountX = 0n;
  const amountY = 10_000_000n;

  const slippagePercentage = 0.05;

  const { instructionsByPositions, lookupTableAddress } =
    await dlmm.initializeMultiplePositionAndAddLiquidityByStrategy2(
      positionKeypairGenerator,
      amountX,
      amountY,
      {
        strategyType: StrategyType.Spot,
        minBinId,
        maxBinId,
      },
      user,
      user,
      slippagePercentage
    );

  // Get lookup table address if applicable
  const altState = {};

  if (lookupTableAddress) {
    const altAccount = await fetchEncodedAccount(rpc, lookupTableAddress);
    assertAccountExists(altAccount);

    // Addresses follow the 56 bytes lookup table metadata
    altState[lookupTableAddress] = getArrayDecoder(getAddressDecoder(), {
      size: "remainder",
    }).decode(altAccount.data.subarray(56));
  }

  const allPromises = [];
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

  for (const {
    positionKeypair,
    transactionInstructions,
  } of instructionsByPositions) {
    const transactions = transactionInstructions.map(async (ixs) => {
      const messageV0 = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(user, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
        (m) =>
          appendTransactionMessageInstructions(
            [setComputeUnitLimitIx(), ...ixs],
            m
          ),
        (m) => compressTransactionMessageUsingAddressLookupTables(m, altState)
      );

      const transaction = await signTransactionMessageWithSigners(messageV0);
      assertIsTransactionWithBlockhashLifetime(transaction);

      const signature = getSignatureFromTransaction(transaction);
      console.log(signature);

      return sendAndConfirm(transaction, { commitment: "confirmed" });
    });

    allPromises.push(transactions.flat());
  }

  await Promise.all(allPromises);
}

async function main() {
  user = await createKeyPairSignerFromBytes(
    getBase58Encoder().encode(process.env.USER_PRIVATE_KEY)
  );
  newBalancePosition = await generateKeyPairSigner();
  newImbalancePosition = await generateKeyPairSigner();
  newOneSidePosition = await generateKeyPairSigner();

  const dlmmPool = await DLMM.create(rpc, poolAddress, {
    cluster: "devnet",
  });

  await getActiveBin(dlmmPool);
  await createBalancePosition(dlmmPool);
  await createImbalancePosition(dlmmPool);
  await createOneSidePosition(dlmmPool);
  await getPositionsState(dlmmPool);
  await addLiquidityToExistingPosition(dlmmPool);
  await removePositionLiquidity(dlmmPool);
  await swap(dlmmPool);
  await initializePositionAndAddLiquidityByStrategyParallelExecution(dlmmPool);
}

main();
