import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getU32Encoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { DLMM } from "../dlmm";
import Decimal from "decimal.js";
import { getBinArraysRequiredByPositionRange } from "../dlmm/helpers";

async function initializeBinArrayExample() {
  const funder = await createKeyPairSignerFromBytes(
    new Uint8Array(JSON.parse(process.env.WALLET))
  );

  console.log("Connected wallet", funder.address);

  const poolAddress = address("BfxJcifavkCgznhvAtLsBHQpyNwaTMs2cR986qbH4fPh");

  let rpcUrl = "https://api.mainnet-beta.solana.com";
  const rpc = createSolanaRpc(rpcUrl);
  const dlmmPool = await DLMM.create(rpc, poolAddress, {
    cluster: "mainnet-beta",
  });

  const fromUIPrice = 1.0;
  const toUIPrice = 4.0;

  const toLamportMultiplier = new Decimal(
    10 **
      (dlmmPool.tokenX.mint.data.decimals - dlmmPool.tokenX.mint.data.decimals)
  );

  const minPricePerLamport = new Decimal(fromUIPrice).mul(toLamportMultiplier);
  const maxPricePerLamport = new Decimal(toUIPrice).mul(toLamportMultiplier);

  const minBinId = DLMM.getBinIdFromPrice(
    minPricePerLamport,
    dlmmPool.lbPair.binStep,
    false
  );

  const maxBinId = DLMM.getBinIdFromPrice(
    maxPricePerLamport,
    dlmmPool.lbPair.binStep,
    false
  );

  const binArraysRequired = await getBinArraysRequiredByPositionRange(
    poolAddress,
    minBinId,
    maxBinId,
    dlmmPool.programAddress
  );

  console.log(binArraysRequired);

  const initializeBinArrayIxs = await dlmmPool.initializeBinArrays(
    binArraysRequired.map((b) => b.index),
    funder
  );

  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(funder, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          {
            programAddress: address(
              "ComputeBudget111111111111111111111111111111"
            ),
            data: new Uint8Array([2, ...getU32Encoder().encode(1_400_000)]),
          },
          ...initializeBinArrayIxs,
        ],
        m
      )
  );

  const transaction = await signTransactionMessageWithSigners(message);

  const simulationResult = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(transaction), {
      encoding: "base64",
    })
    .send();

  console.log(simulationResult);
}

initializeBinArrayExample();
