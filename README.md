# DLMM SDK

TypeScript SDK, Rust crate, and CLI for the Meteora DLMM program.

The TypeScript examples and function tables are in
[ts-client/README.md](ts-client/README.md).

## Installation

```bash
pnpm add @meteora-ag/dlmm @solana/kit
# or
npm install @meteora-ag/dlmm @solana/kit
```

The SDK is built on [`@solana/kit`](https://github.com/anza-xyz/kit), a peer
dependency. Releases up to 1.9.16 are built on `@solana/web3.js` 1.x; the
changes are listed in [ts-client/CHANGELOG.md](ts-client/CHANGELOG.md).

## Client

```typescript
import DLMM from '@meteora-ag/dlmm'
import { address, createSolanaRpc } from '@solana/kit'

const rpc = createSolanaRpc('https://api.mainnet-beta.solana.com')
const pool = await DLMM.create(rpc, address('POOL_ADDRESS'))
```

`DLMM.create` loads the pool. The instance quotes swaps, reads bins and
positions, and builds the instructions of a transaction. Builders create a
missing associated token account and wrap or unwrap native SOL in the same
transaction.

A builder takes a `TransactionSigner` for each account that signs and an
`Address` for every other account, and returns `{ instructions }` with the
signers attached. Put the instructions in a transaction message, then sign
and send it:

```typescript
import {
    appendTransactionMessageInstructions,
    assertIsTransactionWithBlockhashLifetime,
    createSolanaRpcSubscriptions,
    createTransactionMessage,
    generateKeyPairSigner,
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
)
const sendAndConfirm = sendAndConfirmTransactionFactory({
    rpc,
    rpcSubscriptions,
})

async function send(
    instructions: Instruction[],
    feePayer: TransactionSigner,
    computeUnitLimit = 400_000,
) {
    const { value: latestBlockhash } = await rpc.getLatestBlockhash().send()
    const message = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(feePayer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
        (m) => appendTransactionMessageInstructions(instructions, m),
        (m) => setTransactionMessageComputeUnitLimit(computeUnitLimit, m),
    )
    const transaction = await signTransactionMessageWithSigners(message)
    assertIsTransactionWithBlockhashLifetime(transaction)
    await sendAndConfirm(transaction, { commitment: 'confirmed' })
}
```

The examples below use this `send`. The SDK does not add compute budget
instructions; set the compute unit limit on the message.

## Swap

```typescript
const swapAmount = 100_000_000n
const swapForY = true // sell X for Y
const binArrays = await pool.getBinArrayForSwap(swapForY)
const quote = pool.swapQuote(swapAmount, swapForY, 1, binArrays)

const { instructions } = await pool.swap({
    inToken: pool.tokenX.publicKey,
    binArraysPubkey: quote.binArraysPubkey,
    inAmount: swapAmount,
    lbPair: pool.pubkey,
    user,
    minOutAmount: quote.minOutAmount,
    outToken: pool.tokenY.publicKey,
})
await send(instructions, user)
```

## Open a position and add liquidity

```typescript
import { StrategyType, autoFillYByStrategy } from '@meteora-ag/dlmm'

const activeBin = await pool.getActiveBin()
const minBinId = activeBin.binId - 10
const maxBinId = activeBin.binId + 10
const totalXAmount = 100_000_000n
const totalYAmount = autoFillYByStrategy(
    activeBin.binId,
    pool.lbPair.binStep,
    totalXAmount,
    activeBin.xAmount,
    activeBin.yAmount,
    minBinId,
    maxBinId,
    StrategyType.Spot,
)
const position = await generateKeyPairSigner()

const { instructions } = await pool.initializePositionAndAddLiquidityByStrategy({
    positionPubKey: position,
    user,
    totalXAmount,
    totalYAmount,
    strategy: {
        maxBinId,
        minBinId,
        strategyType: StrategyType.Spot, // Spot, BidAsk, or Curve
    },
})
await send(instructions, user)
```

## Claim fees

```typescript
const { userPositions } = await pool.getPositionsByUserAndLbPair(user.address)
const claimFeeTxs = await pool.claimAllSwapFee({
    owner: user,
    positions: userPositions,
})
for (const tx of claimFeeTxs) {
    await send(tx.instructions, user)
}
```

## Rust

`commons` in [commons/](commons) is for Rust integrators such as aggregators.
It is not on crates.io; depend on it from git:

```toml
[dependencies]
commons = { git = "https://github.com/MeteoraAg/dlmm-sdk", package = "commons" }
```

It provides the DLMM account types, PDAs and constants, and `quote_exact_in`
and `quote_exact_out` for quoting a swap, including Token-2022 transfer fees
and limit-order liquidity.

```rust
use commons::quote::quote_exact_in;

let quote = quote_exact_in(
    lb_pair,
    &lb_pair_state,
    amount_in,
    swap_for_y,
    bin_arrays,
    bitmap_extension.as_ref(),
    &clock,
    &mint_x_account,
    &mint_y_account,
)?;
```

## CLI

[`cli/`](cli) is a command line for managing DLMM pools. Build it with
`cargo build -p cli`, then run `target/debug/cli --help`.

## CPI Example

[`examples/cpi`](./examples/cpi) is an Anchor program with one instruction
for each DLMM instruction a user can call, from swaps and liquidity to limit
orders.

## Program addresses

- Mainnet-beta: `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`
- Devnet: `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`

## Development

Node 22 and pnpm; Rust per `rust-toolchain.toml`.

```bash
# TypeScript SDK
cd ts-client
pnpm install
pnpm test
pnpm check-types
pnpm generate   # regenerates src/generated from the IDL

# Rust quote tests
cargo t -p commons --test '*'
```

## License

The TypeScript SDK is released under the [ISC License](ts-client/LICENSE).
The on-chain DLMM program is not covered by this license.
