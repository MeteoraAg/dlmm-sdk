import {
  address,
  createNoopSigner,
  createSolanaRpc,
  type Address,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import express from "express";
import { DLMM } from "../dlmm";
import { BinArrayAccount, LbPosition, TokenReserve } from "../dlmm/types";
import { convertToPosition, convertToTransaction, fromHex } from "./utils";
import {
  CollectFeeMode,
  ConcreteFunctionType,
  FunctionType,
} from "../dlmm/constants";
import {
  decodeRewardPerTokenStored,
  isSupportLimitOrder,
} from "../dlmm/helpers";

declare global {
  namespace Express {
    export interface Request {
      pool: Address;
      rpc: string;
      connect: Rpc<SolanaRpcApi>;
    }
  }
}

const app = express();
app.use(express.urlencoded());
// swap-quote receives the bin arrays that get-bin-array-for-swap sent out
app.use(express.json({ limit: "1mb" }));
app.use(function (req, res, next) {
  console.log(req.method, req.url);
  console.log(req.body);

  if (req.headers.pool) req.pool = address(req.headers.pool as string);
  req.rpc = req.headers.rpc as string;
  req.connect = createSolanaRpc(req.rpc);
  next();
});

app.get("/", (req, res) => {
  res.send("Hello World!");
});

// Integers of 64 bits or wider go out as BN serialized them before 2.0.0: hex, zero-padded
// to an even number of digits. The Python client parses some of them with int(x, 16).
function toBnJson(value: bigint): string {
  const hex = (value < 0n ? -value : value).toString(16);
  return (value < 0n ? "-" : "") + (hex.length % 2 === 0 ? hex : `0${hex}`);
}

// Token reserve amounts were a bigint before 2.0.0 and went out as a decimal string.
function tokenReserveJson(tokenReserve: TokenReserve) {
  return { ...tokenReserve, amount: tokenReserve.amount.toString() };
}

function safeStringify(obj: Record<string, any>): string {
  const seen = new WeakSet();
  return JSON.stringify(obj, (key, value) => {
    if (typeof value === "bigint") {
      return toBnJson(value);
    }
    if (value instanceof Uint8Array) {
      return Array.from(value);
    }
    if (typeof value === "object" && value !== null) {
      if (seen.has(value)) {
        return;
      }
      seen.add(value);
    }
    return value;
  });
}

app.get("/dlmm/create", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    return res.status(200).send(
      safeStringify({
        pubkey: dlmm.pubkey,
        programAddress: dlmm.programAddress,
        lbPair: dlmm.lbPair,
        binArrayBitmapExtension: dlmm.binArrayBitmapExtension,
        tokenX: tokenReserveJson(dlmm.tokenX),
        tokenY: tokenReserveJson(dlmm.tokenY),
        rewards: dlmm.rewards.map(
          (reward) => reward && tokenReserveJson(reward),
        ),
        clock: dlmm.clock,
      }),
    );
  } catch (error) {
    return res.status(400).send(error);
  }
});

// app.get('/dlmm/create-multiple', async (req, res) => {
//   try {
//     const poolAddresses = req.pool;
//     const dlmm = await DLMM.createMultiple(req.connect, poolAddresses);
//     return res.status(200).send(safeStringify(dlmm));
//   }
//   catch (error) {
//     return res.status(400).send(error)
//   }
// })

app.post("/dlmm/get-all-lb-pair-positions-by-user", async (req, res) => {
  try {
    const userPublicKey = address(req.body.user);
    const positions = await DLMM.getAllLbPairPositionsByUser(
      req.connect,
      userPublicKey,
    );
    return res.status(200).send(
      safeStringify(
        Object.fromEntries(
          [...positions].map(([key, positionInfo]) => [
            key,
            {
              ...positionInfo,
              tokenX: tokenReserveJson(positionInfo.tokenX),
              tokenY: tokenReserveJson(positionInfo.tokenY),
            },
          ]),
        ),
      ),
    );
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post(
  "/dlmm/create-customizable-permissionless-lb-pair",
  async (req, res) => {
    try {
      const binStep = Number(req.body.binStep);
      const tokenX = address(req.body.tokenX);
      const tokenY = address(req.body.tokenY);
      const activeId = Number(req.body.activeId);
      const feeBps = Number(req.body.feeBps);
      const activationType = parseInt(req.body.activationType);
      const hasAlphaVault = Boolean(req.body.hasAlphaVault);
      const creatorKey = address(req.body.creatorKey);
      const activationPoint =
        req.body.activationPoint !== null
          ? BigInt(req.body.activationPoint)
          : undefined;
      const creatorOnOffControl = Boolean(req.body.creatorOnOffControl);
      const concreteFunctionType = req.body.concreteFunctionType
        ? parseInt(req.body.concreteFunctionType)
        : ConcreteFunctionType.LimitOrder;
      const collectFeeMode = req.body.collectFeeMode
        ? parseInt(req.body.collectFeeMode)
        : CollectFeeMode.InputOnly;
      const { instructions } =
        await DLMM.createCustomizablePermissionlessLbPair(
          req.connect,
          binStep,
          tokenX,
          tokenY,
          activeId,
          feeBps,
          activationType,
          hasAlphaVault,
          createNoopSigner(creatorKey),
          activationPoint,
          creatorOnOffControl,
          concreteFunctionType,
          collectFeeMode,
        );
      const transaction = await convertToTransaction(
        req.connect,
        creatorKey,
        instructions,
      );
      return res.status(200).send(safeStringify(transaction));
    } catch (error) {
      console.log(error);
      return res.status(400).send(error);
    }
  },
);

app.get("/dlmm/get-active-bin", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const activeBin = await dlmm.getActiveBin();
    return res.status(200).send(safeStringify(activeBin));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/from-price-per-lamport", async (req, res) => {
  try {
    const pricePerLamport = req.body.price;

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const from = dlmm.fromPricePerLamport(pricePerLamport);
    return res.status(200).send({ price: from });
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/to-price-per-lamport", async (req, res) => {
  try {
    const price = req.body.price;

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const to = dlmm.toPricePerLamport(price);
    return res.status(200).send({ price: to });
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post(
  "/dlmm/initialize-position-and-add-liquidity-by-strategy",
  async (req, res) => {
    try {
      const positionPublicKey = req.body.positionPubKey;
      const userPublicKey = req.body.userPublicKey;
      const totalXAmount = BigInt(req.body.totalXAmount);
      const totalYAmount = BigInt(req.body.totalYAmount);
      const maxBinId = req.body.maxBinId;
      const minBinId = req.body.minBinId;
      const strategyType = parseInt(req.body.strategyType);
      const user = address(userPublicKey);
      const data = {
        positionPubKey: createNoopSigner(address(positionPublicKey)),
        user: createNoopSigner(user),
        totalXAmount,
        totalYAmount,
        strategy: {
          maxBinId,
          minBinId,
          strategyType,
        },
      };

      const poolAddress = req.pool;
      const dlmm = await DLMM.create(req.connect, poolAddress);
      const { instructions } =
        await dlmm.initializePositionAndAddLiquidityByStrategy(data);
      const position = await convertToTransaction(
        req.connect,
        user,
        instructions,
        {},
      );
      return res.status(200).send(safeStringify(position));
    } catch (error) {
      console.log(error);
      return res.status(400).send(error);
    }
  },
);

app.post("/dlmm/add-liquidity-by-strategy", async (req, res) => {
  try {
    const positionPublicKey = req.body.positionPubKey;
    const userPublicKey = req.body.userPublicKey;
    const totalXAmount = BigInt(req.body.totalXAmount);
    const totalYAmount = BigInt(req.body.totalYAmount);
    const maxBinId = req.body.maxBinId;
    const minBinId = req.body.minBinId;
    const strategyType = parseInt(req.body.strategyType);
    const user = address(userPublicKey);
    const data = {
      positionPubKey: address(positionPublicKey),
      user: createNoopSigner(user),
      totalXAmount,
      totalYAmount,
      strategy: {
        maxBinId,
        minBinId,
        strategyType,
      },
    };

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const { instructions } = await dlmm.addLiquidityByStrategy(data);
    const position = await convertToTransaction(
      req.connect,
      user,
      instructions,
      {},
    );
    return res.status(200).send(safeStringify(position));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/get-positions-by-user-and-lb-pair", async (req, res) => {
  try {
    const userPublicKey = req.body.userPublicKey;

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const { activeBin, userPositions } = await dlmm.getPositionsByUserAndLbPair(
      address(userPublicKey),
    );
    return res.status(200).send(
      safeStringify({
        activeBin,
        userPositions,
      }),
    );
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/remove-liquidity", async (req, res) => {
  try {
    const positionPublicKey = req.body.positionPubKey;
    const userPublicKey = req.body.userPublicKey;
    const binIds = req.body.binIds;
    const bps = Number(req.body.bps);
    const shouldClaimAndClose = req.body.shouldClaimAndClose;

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);

    const fromBinId = Math.min(...binIds);
    const toBinId = Math.max(...binIds);

    const user = address(userPublicKey);
    const txs = await dlmm.removeLiquidity({
      position: address(positionPublicKey),
      user: createNoopSigner(user),
      fromBinId,
      toBinId,
      bps,
      shouldClaimAndClose,
    });
    const removeTxs = await Promise.all(
      txs.map(({ instructions }) =>
        convertToTransaction(req.connect, user, instructions, { buffer: 0.3 }),
      ),
    );
    return res.status(200).send(safeStringify(removeTxs));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/close-position", async (req, res) => {
  try {
    const owner = address(req.body.owner);
    const position = convertToPosition(req.body.position);

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const { instructions } = await dlmm.closePosition({
      owner: createNoopSigner(owner),
      position,
    });
    const closeTx = await convertToTransaction(
      req.connect,
      owner,
      instructions,
      {},
    );
    return res.status(200).send(safeStringify(closeTx));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/get-bin-array-for-swap", async (req, res) => {
  try {
    const swapYtoX = Boolean(req.body.swapYToX);
    const count = parseInt(req.body.count);

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const supportLimitOrder = isSupportLimitOrder(dlmm.lbPair);
    const binArray = (await dlmm.getBinArrayForSwap(swapYtoX, count)).map(
      (binArray) => ({
        publicKey: binArray.publicKey,
        account: {
          ...binArray.account,
          index: binArray.account.index.toString(16),
          bins: binArray.account.bins.map((bin) => ({
            amountX: bin.amountX.toString(16),
            amountY: bin.amountY.toString(16),
            feeAmountXPerTokenStored: bin.feeAmountXPerTokenStored.toString(16),
            feeAmountYPerTokenStored: bin.feeAmountYPerTokenStored.toString(16),
            liquiditySupply: bin.liquiditySupply.toString(16),
            price: bin.price.toString(16),
            fulfilledOrderAmountX: bin.fulfilledOrderAmountX.toString(16),
            fulfilledOrderAmountY: bin.fulfilledOrderAmountY.toString(16),
            limitOrderFeeAskSide: bin.limitOrderFeeAskSide.toString(16),
            limitOrderFeeBidSide: bin.limitOrderFeeBidSide.toString(16),
            openOrderAmount: bin.openOrderAmount.toString(16),
            totalProcessingOrderAmount:
              bin.totalProcessingOrderAmount.toString(16),
            processedOrderRemainingAmount:
              bin.processedOrderRemainingAmount.toString(16),
            orderAge: bin.orderAge,
            limitOrderAskSide: bin.limitOrderAskSide,
            rewardPerTokenStored: (supportLimitOrder
              ? [0n, 0n]
              : decodeRewardPerTokenStored(bin)
            ).map((r) => r.toString(16)),
          })),
        },
      }),
    );

    return res.status(200).send(safeStringify(binArray));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/swap-quote", async (req, res) => {
  try {
    const swapYtoX = req.body.swapYToX;
    const swapAmount = BigInt(req.body.amount);
    const allowedSlippage = Number(req.body.allowedSlippage);
    const binArrays: BinArrayAccount[] = req.body.binArrays.map((bin) => ({
      publicKey: address(bin["publicKey"]),
      account: {
        ...bin["account"],
        index: fromHex(bin["account"]["index"]),
        lbPair: address(bin["account"]["lbPair"]),
        bins: bin["account"]["bins"].map((b) => ({
          amountX: fromHex(b["amountX"]),
          amountY: fromHex(b["amountY"]),
          feeAmountXPerTokenStored: fromHex(b["feeAmountXPerTokenStored"]),
          feeAmountYPerTokenStored: fromHex(b["feeAmountYPerTokenStored"]),
          liquiditySupply: fromHex(b["liquiditySupply"]),
          price: fromHex(b["price"]),
          fulfilledOrderAmountX: fromHex(b["fulfilledOrderAmountX"]),
          fulfilledOrderAmountY: fromHex(b["fulfilledOrderAmountY"]),
          limitOrderFeeAskSide: fromHex(b["limitOrderFeeAskSide"]),
          limitOrderFeeBidSide: fromHex(b["limitOrderFeeBidSide"]),
          openOrderAmount: fromHex(b["openOrderAmount"]),
          totalProcessingOrderAmount: fromHex(b["totalProcessingOrderAmount"]),
          processedOrderRemainingAmount: fromHex(
            b["processedOrderRemainingAmount"],
          ),
          orderAge: b["orderAge"],
          limitOrderAskSide: b["limitOrderAskSide"],
          rewardPerTokenStored: b["rewardPerTokenStored"].map(fromHex),
        })),
      },
    }));
    const isPartialFill = req.body.isPartialFilled;

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    // const binArrays = await dlmm.getBinArrayForSwap(swapYtoX, 10); // TEMP SOLUTION
    const quote = dlmm.swapQuote(
      swapAmount,
      swapYtoX,
      allowedSlippage,
      binArrays,
      isPartialFill,
    );
    return res.status(200).send(safeStringify(quote));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/swap", async (req, res) => {
  try {
    const inToken = address(req.body.inToken);
    const outToken = address(req.body.outToken);
    const inAmount = BigInt(req.body.inAmount);
    const minOutAmount = BigInt(req.body.minOutAmount);
    const lbPair = address(req.body.lbPair);
    const user = address(req.body.userPublicKey);
    const binArraysPubkey = req.body.binArrays.map((bin: string) =>
      address(bin),
    );

    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const { instructions } = await dlmm.swap({
      inToken,
      outToken,
      inAmount,
      minOutAmount,
      lbPair,
      user: createNoopSigner(user),
      binArraysPubkey,
    });
    const swap = await convertToTransaction(
      req.connect,
      user,
      instructions,
      {},
    );
    return res.status(200).send(safeStringify(swap));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.get("/dlmm/refetch-states", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    await dlmm.refetchStates();
    return res.status(200).send("Refetched states successfully");
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.get("/dlmm/get-bin-arrays", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const supportLimitOrder = isSupportLimitOrder(dlmm.lbPair);
    const binArray = (await dlmm.getBinArrays()).map((bin) => ({
      publicKey: bin.publicKey,
      account: {
        ...bin.account,
        index: bin.account.index.toString(16),
        bins: bin.account.bins.map((b) => ({
          amountX: b.amountX.toString(16),
          amountY: b.amountY.toString(16),
          feeAmountXPerTokenStored: b.feeAmountXPerTokenStored.toString(16),
          feeAmountYPerTokenStored: b.feeAmountYPerTokenStored.toString(16),
          liquiditySupply: b.liquiditySupply.toString(16),
          price: b.price.toString(16),
          rewardPerTokenStored: (supportLimitOrder
            ? [0n, 0n]
            : decodeRewardPerTokenStored(b)
          ).map((r) => r.toString(16)),
        })),
      },
    }));
    return res.status(200).send(safeStringify(binArray));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.get("/dlmm/get-fee-info", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const feeInfo = dlmm.getFeeInfo();
    return res.status(200).send(safeStringify(feeInfo));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.get("/dlmm/get-dynamic-fee", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const dlmm = await DLMM.create(req.connect, poolAddress);
    const dynamicFee = dlmm.getDynamicFee();
    return res.status(200).send({ fee: dynamicFee.toString() });
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/get-bin-id-from-price", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const price = req.body.price;
    const min = Boolean(req.body.min);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const binId = dlmm.getBinIdFromPrice(price, min);
    return res.status(200).send({ binId });
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/get-bins-around-active-bin", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const numberOfBinsToTheLeft = parseInt(req.body.numberOfBinsToTheLeft);
    const numberOfBinsToTheRight = parseInt(req.body.numberOfBinsToTheRight);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const bins = await dlmm.getBinsAroundActiveBin(
      numberOfBinsToTheLeft,
      numberOfBinsToTheRight,
    );
    return res.status(200).send(safeStringify(bins));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/get-bins-between-min-and-max-price", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const minPrice = req.body.minPrice;
    const maxPrice = req.body.maxPrice;

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const bins = await dlmm.getBinsBetweenMinAndMaxPrice(minPrice, maxPrice);
    return res.status(200).send(safeStringify(bins));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/get-bins-between-lower-and-upper-bound", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const lowerBound = parseInt(req.body.lowerBound);
    const upperBound = parseInt(req.body.upperBound);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const bins = await dlmm.getBinsBetweenLowerAndUpperBound(
      lowerBound,
      upperBound,
    );
    return res.status(200).send(safeStringify(bins));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/claim-lm-reward", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const owner = address(req.body.owner);
    const position = convertToPosition(req.body.position);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const txs = await dlmm.claimLMReward({
      owner: createNoopSigner(owner),
      position,
    });
    const tx = await Promise.all(
      txs.map(({ instructions }) =>
        convertToTransaction(req.connect, owner, instructions, {}),
      ),
    );
    return res.status(200).send(safeStringify(tx));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/claim-all-lm-rewards", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const owner = address(req.body.owner);
    const positions = req.body.positions.map(convertToPosition);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const txs = await dlmm.claimAllLMRewards({
      owner: createNoopSigner(owner),
      positions,
    });
    const tx = await Promise.all(
      txs.map(({ instructions }) =>
        convertToTransaction(req.connect, owner, instructions, {}),
      ),
    );
    return res.status(200).send(safeStringify(tx));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/claim-swap-fee", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const owner = address(req.body.owner);
    const position = convertToPosition(req.body.position);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const txs = await dlmm.claimSwapFee({
      owner: createNoopSigner(owner),
      position,
    });
    const tx = await Promise.all(
      txs.map(({ instructions }) =>
        convertToTransaction(req.connect, owner, instructions, {}),
      ),
    );
    return res.status(200).send(safeStringify(tx));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/claim-all-swap-fee", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const owner = address(req.body.owner);
    const positions = req.body.positions.map(convertToPosition);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const txs = await dlmm.claimAllSwapFee({
      owner: createNoopSigner(owner),
      positions,
    });
    const tx = await Promise.all(
      txs.map(({ instructions }) =>
        convertToTransaction(req.connect, owner, instructions, {}),
      ),
    );
    return res.status(200).send(safeStringify(tx));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.post("/dlmm/claim-all-rewards", async (req, res) => {
  try {
    const poolAddress = req.pool;
    const owner = address(req.body.owner);
    const positions = req.body.positions.map(convertToPosition);

    const dlmm = await DLMM.create(req.connect, poolAddress);
    const txs = await dlmm.claimAllRewards({
      owner: createNoopSigner(owner),
      positions,
    });
    const tx = await Promise.all(
      txs.map(({ instructions }) =>
        convertToTransaction(req.connect, owner, instructions, {}),
      ),
    );
    return res.status(200).send(safeStringify(tx));
  } catch (error) {
    console.log(error);
    return res.status(400).send(error);
  }
});

app.listen(3000, () => {
  console.log("Server is running on http://localhost:3000");
});
