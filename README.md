# DLMM SDK

TypeScript SDK, Rust crate and CLI for the [Meteora DLMM](https://docs.meteora.ag/developer-guides/dlmm) program.

## Installation

```bash
npm install @meteora-ag/dlmm @solana/kit
# or
pnpm add @meteora-ag/dlmm @solana/kit
```

`@solana/kit` is a peer dependency.

## Initialization

```ts
import DLMM from '@meteora-ag/dlmm'
import { address, createSolanaRpc } from '@solana/kit'

const rpc = createSolanaRpc('https://api.mainnet-beta.solana.com')

const USDC_USDT_POOL = address('ARwi1S4DaiTG5DX7S4M4ZsrXqpMD1MrTmbu9ue2tpmEq')
const dlmmPool = await DLMM.create(rpc, USDC_USDT_POOL);

// If you need to create multiple, can consider using `createMultiple`
const dlmmPools = await DLMM.createMultiple(rpc, [USDC_USDT_POOL, ...]);

```

## Sending a transaction

The SDK builds instructions and leaves the transaction to the caller. The builders return `{ instructions }` (or an array of them), and the signers a builder takes ride on its instructions. This helper puts the instructions in a version 0 transaction message, signs with the fee payer and with every signer the instructions carry, and sends it. The examples below use it as `send`, for instance `await send(tx.instructions, user)` with the `tx` returned by a builder.

```ts
import {
  appendTransactionMessageInstructions,
  assertIsTransactionWithBlockhashLifetime,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit'

const rpcSubscriptions = createSolanaRpcSubscriptions(
  'wss://api.mainnet-beta.solana.com',
);
const sendAndConfirm = sendAndConfirmTransactionFactory({
  rpc,
  rpcSubscriptions,
});

async function send(
  instructions: Instruction[],
  feePayer: TransactionSigner,
  computeUnitLimit = 400_000,
) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => setTransactionMessageComputeUnitLimit(computeUnitLimit, m),
  );
  const transaction = await signTransactionMessageWithSigners(message);
  assertIsTransactionWithBlockhashLifetime(transaction);
  await sendAndConfirm(transaction, { commitment: 'confirmed' });
}
```

The transaction version is the caller's choice: the builders return the same instructions for every version, and the helper above sends them as version 0. A version 1 transaction has no default limits. Its compute unit limit and its loaded accounts data size limit are zero until the message sets them, and it fails with `MaxLoadedAccountsDataSizeExceeded` when they are left out. This variant of the helper takes both from a simulation. It uses the imports and `sendAndConfirm` of the helper above.

```ts
import {
  estimateResourceLimitsFactory,
  setTransactionMessageLoadedAccountsDataSizeLimit,
} from '@solana/kit'

const estimateResourceLimits = estimateResourceLimitsFactory({ rpc });

async function send(instructions: Instruction[], feePayer: TransactionSigner) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const { computeUnitLimit, loadedAccountsDataSizeLimit } =
    await estimateResourceLimits(message);
  const transaction = await signTransactionMessageWithSigners(
    pipe(
      message,
      (m) =>
        setTransactionMessageComputeUnitLimit(
          Math.min(Math.ceil(computeUnitLimit * 1.2), 1_400_000),
          m,
        ),
      (m) =>
        setTransactionMessageLoadedAccountsDataSizeLimit(
          Math.ceil(loadedAccountsDataSizeLimit / 32_768) * 32_768,
          m,
        ),
    ),
  );
  assertIsTransactionWithBlockhashLifetime(transaction);
  await sendAndConfirm(transaction, { commitment: 'confirmed' });
}
```

- Any signer can be the fee payer. It need not be a signer of the instructions.
- The SDK adds no compute budget instructions. The caller sets the compute unit limit, as `send` does. The version 0 helper takes it as `computeUnitLimit`, which defaults to 400,000. Raise it for a transaction that needs more.
- The version 1 helper sets the compute unit limit 20% over what the simulation used, up to the maximum of 1,400,000, because an instruction such as a swap can cost more by the time it lands. It rounds the loaded accounts data size up to the next 32 KiB, which leaves room for an account that is created or grows after the simulation.
- On version 1 the limits and the priority fee are fields of the message, and compute budget instructions do nothing. The priority fee is a total in lamports, set with `setTransactionMessagePriorityFeeLamports`. On version 0 it is a price per compute unit, set with `setTransactionMessageComputeUnitPrice`.
- A version 1 transaction holds up to 4,096 bytes and 64 accounts, and cannot use address lookup tables.
- A wallet that does not support version 1 rejects the signing request. `getTransaction` returns a version 1 transaction only when `maxSupportedTransactionVersion` is `1`.

## Usage

### Get active bin

```ts
const activeBin = await dlmmPool.getActiveBin();
const activeBinPriceLamport = activeBin.price;
const activeBinPricePerToken = dlmmPool.fromPricePerLamport(
  Number(activeBin.price),
);
```

### Create balance position

```ts
const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
const minBinId = activeBin.binId - TOTAL_RANGE_INTERVAL;
const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL;

const totalXAmount = BigInt(100 * 10 ** baseMint.decimals);
const totalYAmount = autoFillYByStrategy(
  activeBin.binId,
  dlmmPool.lbPair.binStep,
  totalXAmount,
  activeBin.xAmount,
  activeBin.yAmount,
  minBinId,
  maxBinId,
  StrategyType.Spot, // can be StrategyType.Spot, StrategyType.BidAsk, StrategyType.Curve
);
const newBalancePosition = await generateKeyPairSigner();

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
      strategyType: StrategyType.Spot, // can be StrategyType.Spot, StrategyType.BidAsk, StrategyType.Curve
    },
  });

try {
  const createBalancePositionTxHash = await send(
    createPositionTx.instructions,
    user,
  );
} catch (error) {}
```

### Create imbalance position

```ts
const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
const minBinId = activeBin.binId - TOTAL_RANGE_INTERVAL;
const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL;

const totalXAmount = BigInt(100 * 10 ** baseMint.decimals);
const totalYAmount = BigInt(0.5 * 10 ** 9); // SOL
const newImbalancePosition = await generateKeyPairSigner();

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
      strategyType: StrategyType.Spot, // can be StrategyType.Spot, StrategyType.BidAsk, StrategyType.Curve
    },
  });

try {
  const createBalancePositionTxHash = await send(
    createPositionTx.instructions,
    user,
  );
} catch (error) {}
```

### Create one side position

```ts
const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
const minBinId = activeBin.binId;
const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL * 2;

const totalXAmount = BigInt(100 * 10 ** baseMint.decimals);
const totalYAmount = 0n;
const newOneSidePosition = await generateKeyPairSigner();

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
      strategyType: StrategyType.Spot, // can be StrategyType.Spot, StrategyType.BidAsk, StrategyType.Curve
    },
  });

try {
  const createOneSidePositionTxHash = await send(
    createPositionTx.instructions,
    user,
  );
} catch (error) {}
```

### Get list of positions

```ts
const { userPositions } = await dlmmPool.getPositionsByUserAndLbPair(
  user.address,
);
const binData = userPositions[0].positionData.positionBinData;
```

### Add liquidity to existing position

```ts
const TOTAL_RANGE_INTERVAL = 10; // 10 bins on each side of the active bin
const minBinId = activeBin.binId - TOTAL_RANGE_INTERVAL;
const maxBinId = activeBin.binId + TOTAL_RANGE_INTERVAL;

const totalXAmount = BigInt(100 * 10 ** baseMint.decimals);
const totalYAmount = autoFillYByStrategy(
  activeBin.binId,
  dlmmPool.lbPair.binStep,
  totalXAmount,
  activeBin.xAmount,
  activeBin.yAmount,
  minBinId,
  maxBinId,
  StrategyType.Spot, // can be StrategyType.Spot, StrategyType.BidAsk, StrategyType.Curve
);

// Add Liquidity to existing position
const addLiquidityTx = await dlmmPool.addLiquidityByStrategy({
  positionPubKey: newBalancePosition.address,
  user,
  totalXAmount,
  totalYAmount,
  strategy: {
    maxBinId,
    minBinId,
    strategyType: StrategyType.Spot, // can be StrategyType.Spot, StrategyType.BidAsk, StrategyType.Curve
  },
});

try {
  const addLiquidityTxHash = await send(addLiquidityTx.instructions, user);
} catch (error) {}
```

### Remove liquidity

```ts
const userPosition = userPositions.find(
  ({ publicKey }) => publicKey === newBalancePosition.address,
);
// Remove Liquidity
const binIdsToRemove = userPosition.positionData.positionBinData.map(
  (bin) => bin.binId,
);
const removeLiquidityTx = await dlmmPool.removeLiquidity({
  position: userPosition.publicKey,
  user,
  fromBinId: binIdsToRemove[0],
  toBinId: binIdsToRemove[binIdsToRemove.length - 1],
  bps: 100 * 100, // 100% (range from 0 to 100 * 100)
  shouldClaimAndClose: true, // should claim swap fee and close position together
});

try {
  for (let tx of removeLiquidityTx) {
    const removeBalanceLiquidityTxHash = await send(tx.instructions, user);
  }
} catch (error) {}
```

### Claim fee

```ts
async function claimFee(dlmmPool: DLMM) {
  const claimFeeTxs = await dlmmPool.claimAllSwapFee({
    owner: user,
    positions: userPositions,
  });

  try {
    for (const claimFeeTx of claimFeeTxs) {
      const claimFeeTxHash = await send(claimFeeTx.instructions, user);
    }
  } catch (error) {}
}
```

### Close position

```ts
const closePositionTx = await dlmmPool.closePosition({
  owner: user,
  position: userPosition,
});

try {
  const closePositionTxHash = await send(closePositionTx.instructions, user);
} catch (error) {}
```

### Swap

```ts
const swapAmount = BigInt(0.1 * 10 ** 9);
// Swap quote
const swapForY = true; // swap token X for token Y
const binArrays = await dlmmPool.getBinArrayForSwap(swapForY);

const swapQuote = await dlmmPool.swapQuote(
  swapAmount,
  swapForY,
  1,
  binArrays,
);

// Swap
const swapTx = await dlmmPool.swap({
  inToken: dlmmPool.tokenX.publicKey,
  binArraysPubkey: swapQuote.binArraysPubkey,
  inAmount: swapAmount,
  lbPair: dlmmPool.pubkey,
  user,
  minOutAmount: swapQuote.minOutAmount,
  outToken: dlmmPool.tokenY.publicKey,
});

try {
  const swapTxHash = await send(swapTx.instructions, user);
} catch (error) {}
```

## Generated client

The package also exports the client generated from the program IDL with [Codama](https://github.com/codama-idl/codama): `get<Name>Instruction` and `get<Name>InstructionAsync` build an instruction, `fetch<Name>` and `decode<Name>` read an account, and the program's error codes are exported with it. It covers every instruction, account and event of the program, including what `DLMM` does not wrap.

The generated `fetch<Name>` and `decode<Name>` functions do not check the owner or the discriminator of the account. `<NAME>_DISCRIMINATOR` is exported for that check.

A `parse<Name>Instruction` function does not check the discriminator of the instruction. Identify the instruction first with `identifyLbClmmInstruction`, or call `parseLbClmmInstruction`, which does both.

The builders take the accounts the IDL names. Remaining accounts, such as the bin arrays of a swap or of a liquidity change and the transfer hook accounts, are not part of an input: append them to the instruction's `accounts`. The `DLMM` methods add them. The plan and send functions of the `lbClmmProgram()` plugin use the instruction as built.

## Static functions

| Function                            | Description                                                                        | Return                               |
| ----------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------ |
| `create`                            | Given the DLMM address, create an instance to access the state and functions       | `Promise<DLMM>`                      |
| `createMultiple`                    | Given a list of DLMM addresses, create instances to access the state and functions | `Promise<Array<DLMM>>`               |
| `getAllPresetParameters`            | Get all the preset params (use to create DLMM pool)                                | `Promise<PresetParams>`              |
| `createLbPair2`                     | Create a DLMM pool from a preset parameter                                         | `Promise<{ instructions: Instruction[] }>` |
| `createCustomizablePermissionlessLbPair2` | Create a DLMM pool with a custom fee, activation and creator control               | `Promise<{ instructions: Instruction[] }>` |
| `getAllLbPairPositionsByUser`       | Get user's all positions for all DLMM pools                                        | `Promise<Map<string, PositionInfo>>` |
| `getPositionsByUserAndTokenAddress` | Get user's positions across all DLMM pools that contain a given token mint         | `Promise<Map<string, PositionInfo>>` |
| `getLimitOrdersByUserAndTokenAddress` | Get user's limit orders across all DLMM pools that contain a given token mint, grouped by LB pair | `Promise<Map<string, LimitOrderInfo>>` |

## DLMM instance functions

| Function                                      | Description                                                                                                                   | Return                                                                                             |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `refetchStates`                               | Update onchain state of DLMM instance. It's recommend to call this before interact with the program (Deposit/ Withdraw/ Swap) | `Promise<void>`                                                                                    |
| `getBinArrays`                                | Retrieves List of Bin Arrays                                                                                                  | `Promise<BinArrayAccount[]>`                                                                       |
| `getBinArrayForSwap`                          | Retrieves List of Bin Arrays for swap purpose                                                                                 | `Promise<BinArrayAccount[]>`                                                                       |
| `getFeeInfo`                                  | Retrieves LbPair's fee info including `base fee`, `protocol fee` & `max fee`                                                  | `FeeInfo`                                                                                          |
| `getDynamicFee`                               | Retrieves LbPair's dynamic fee                                                                                                | `Decimal`                                                                                          |
| `getBinsAroundActiveBin`                      | retrieves a specified number of bins to the left and right of the active bin and returns them along with the active bin ID.   | `Promise<{ activeBin: number; bins: BinLiquidity[] }>`                                             |
| `getBinsBetweenMinAndMaxPrice`                | Retrieves a list of bins within a specified price                                                                             | `Promise<{ activeBin: number; bins: BinLiquidity[] }>`                                             |
| `getBinsBetweenLowerAndUpperBound`            | retrieves a list of bins between a lower and upper bin ID and returns the active bin ID and the list of bins.                 | `Promise<{ activeBin: number; bins: BinLiquidity[] }>`                                             |
| `toPricePerLamport`                           | Converts a real price of bin to lamport price                                                                                 | `string`                                                                                           |
| `fromPricePerLamport`                         | converts a price per lamport value to a real price of bin                                                                     | `string`                                                                                           |
| `getActiveBin`                                | Retrieves the active bin ID and its corresponding price                                                                       | `Promise<{ binId: number; price: string }>`                                                        |
| `getPriceOfBinByBinId`                        | Get the price of a bin based on its bin ID                                                                                    | `string`                                                                                           |
| `getBinIdFromPrice`                           | get bin ID based on a given price and a boolean flag indicating whether to round down or up.                                  | `number`                                                                                           |
| `getPositionsByUserAndLbPair`                 | Retrieves positions by user and LB pair, including active bin and user positions.                                             | `Promise<{ activeBin: { binId: any; price: string; }; userPositions: Array<Position>;}>`           |
| `initializePositionAndAddLiquidityByStrategy` | Initializes a position and adds liquidity                                                                                     | `Promise<{ instructions: Instruction[] }>` |
| `addLiquidityByStrategy`                      | Add liquidity to existing position                                                                                            | `Promise<{ instructions: Instruction[] }>` |
| `removeLiquidity`                             | function is used to remove liquidity from a position, with the option to claim rewards and close the position.                | `Promise<{ instructions: Instruction[] }[]>` |
| `closePosition`                               | Closes a position                                                                                                             | `Promise<{ instructions: Instruction[] }>` |
| `swapQuote`                                   | Quote for a swap                                                                                                              | `SwapQuote`                                                                                        |
| `swap`                                        | Swap token within the LbPair                                                                                                  | `Promise<{ instructions: Instruction[] }>`                                                                             |
| `claimLMReward`                               | Claim rewards for a specific position owned by a specific owner                                                               | `Promise<{ instructions: Instruction[] }[]>` |
| `claimAllLMRewards`                           | Claim all liquidity mining rewards for a given owner and their positions.                                                     | `Promise<{ instructions: Instruction[] }[]>`                                                                           |
| `claimSwapFee`                                | Claim swap fees for a specific position owned by a specific owner                                                             | `Promise<{ instructions: Instruction[] }[]>` |
| `claimAllSwapFee`                             | Claim swap fees for multiple positions owned by a specific owner                                                              | `Promise<{ instructions: Instruction[] }[]>` |
| `claimAllRewards`                             | Claim swap fees and LM rewards for multiple positions owned by a specific owner                                               | `Promise<{ instructions: Instruction[] }[]>`                                                                           |
| `syncWithMarketPrice`                         | Sync the pool current active bin to match nearest market price bin                                                            | `Promise<{ instructions: Instruction[] }>`                                                                             |
| `getPairPubkeyIfExists`                       | Get existing pool address given parameter, if not return null                                                                 | `Promise<Address \| null>` |
| `getMaxPriceInBinArrays`                      | Get max price of the last bin that has liquidity given bin arrays                                                             | `Promise<string                                                                       \| null>`    |

## Development

```bash
pnpm install
pnpm test
```

## Rust

[`commons`](./commons) has the swap quotes, PDAs, account types and Token-2022 helpers for Rust integrators such as aggregators. [`cli`](./cli) is a command line tool on top of it.

```bash
cargo test --workspace
```

## CPI example

[`examples/cpi`](./examples/cpi) is an Anchor program with one instruction for each DLMM instruction a user can call, from swaps and liquidity to limit orders.

## Deployments

- Mainnet-beta: LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo
- Devnet: LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo
