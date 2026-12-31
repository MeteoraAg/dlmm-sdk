# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

### Changed

- The TypeScript package is at the root of the repository, in `src` and `tests`. `ts-client` is gone. The published package is the same.
- The IDL is in `src/idl/dlmm.json`, with a copy for the Rust crate in `commons/idls`. `idls` is gone.
- The program binaries and accounts the tests load are in `tests/fixtures`. `artifacts` and `keys` are gone.

### Deprecated

### Removed

- `python-client`, and the HTTP server in `ts-client` that it needs. It was never published to PyPI.
- The `market_making` example. It could not send a transaction.
- The scripts in `command_list` and the TypeScript examples in `ts-client/src/examples`. The commands are in the CLI's `--help`, and the TypeScript examples in the [docs](https://docs.meteora.ag/developer-guides/dlmm/typescript-sdk/examples).

### Fixed

### Security

## @meteora-ag/dlmm [2.1.0] - [PR #347](https://github.com/MeteoraAg/dlmm-sdk/pull/347)

### Added

- `RebalancePosition` has `initialUpperBinId`, the highest bin of the position before the rebalance.

### Changed

- `swapQuote` throws a `DlmmSdkError` named `SWAP_QUOTE_ZERO_OUTPUT` when the output is 0 after the transfer fee. The program rejects that swap, but the quote was returned before.
- The quotes and cost breakdowns read the rent from the cluster: `quoteCreatePosition`, `quoteExtendPosition`, `quoteCreateLimitOrder`, `seedLiquidity`, `seedLiquiditySingleBin` and the simulated rebalances. They used fixed amounts before, about twice the current rent.
- `BIN_ARRAY_FEE`, `POSITION_FEE`, `TOKEN_ACCOUNT_FEE`, `POOL_FEE`, `BIN_ARRAY_BITMAP_FEE` and their `_BN` versions have the current rent.
- `BIN_ARRAY_DEFAULT_VERSION` is 2, the version of the bin arrays that the program creates. It was 3 before.
- The `status` of a limit order bin is the program's. A filled order stays `PartialFilled` until a later order in its bin is processed, and was `Fulfilled` before. To find filled orders, check that `unfilledAmountX` and `unfilledAmountY` are `"0"`.
- `createLbPair` and `createLbPair2` throw "Pool already exists" only when the pool exists at the address the program gives it. They also threw for a pool with the same parameters at another address before.
- `findOptimumDecompressMultiplier` returns the smallest multiplier with which every amount fits the program's u32, and ignores the token decimals.

### Deprecated

- `BIN_ARRAY_FEE`, `POSITION_FEE`, `TOKEN_ACCOUNT_FEE`, `POOL_FEE`, `BIN_ARRAY_BITMAP_FEE` and their `_BN` versions. Read the rent with `getMinimumBalanceForRentExemption`.

### Fixed

- `swapQuote` measures the price impact correctly when the pair takes its fee from the output token.
- `swapQuote` and `swapQuoteExactOut` skip a wide gap without liquidity in one step. They went through every bin of it before.
- `addLiquidityByStrategyChunkable` still fits when the active bin moves within the `slippage` and the deposit makes the position wider. The transaction failed before.
- `addLiquidityByStrategyChunkable` can fill a wide gap below a position. It grows the position in transactions of its own first when the deposit would run out of compute.
- `rebalancePosition` grows a position downward when it is too close to the highest bin of the pair to grow upward. The transaction failed before.
- `placeLimitOrder`, `rebalancePosition` and `addLiquidityByStrategyChunkable` leave out a bitmap extension that does not exist and that only the slippage reaches. The transaction failed before.
- `addLiquidityByWeight2` creates every missing bin array when `binPerChunk` is above 70, and rejects a gap in the distribution after bin 0.
- `closePosition` and `closePositionIfEmpty` return the rent to the owner of the position, so an operator can close it. The transaction failed before.
- `quoteCreatePosition` counts only the bin arrays of the range, and the bitmap extension only when it does not exist.
- `rentalCostLamports` of a simulated rebalance counts the lamports that the position already holds.
- The Curve strategy leaves nothing in the last bin of the X side. One unit there could be too little liquidity for the program, which failed the deposit. The amounts of the other bins change slightly.
- The BidAsk strategy can deposit into a single bin at any amount.
- `seedLiquidity` follows the curve in every bin. A small seed left up to a third of its amount in the last bin before.
- `toWeightDistribution` keeps its precision at very low prices.
- `increaseOracleLength` can add more than 320 observations. It splits them over several instructions.
- `createCustomizablePermissionlessLbPair` accepts a fee that needs a base fee power factor. It threw before.
- `getPairPubkeyIfExists` no longer returns a limit order pair when `ConcreteFunctionType.LiquidityMining` is asked for.
- `getEmissionRate` returns `undefined` for a reward from its end time on, not one second later.
- `ADMIN.devnet` is the admin of the deployed program.

## dlmm-commons [0.4.0] - [PR #347](https://github.com/MeteoraAg/dlmm-sdk/pull/347)

### Changed

- **Breaking:** the crate is named `dlmm-commons`. It was `commons` before.
- **Breaking:** it is on Anchor 1.2.1 and Rust 1.97.1. The features `solana-v3` (default) and `solana-v4` select the Solana crates.
- **Breaking:** `quote_exact_in` and `quote_exact_out` take a params struct and the raw data of the mints. The errors are the program's, and the PDA helpers return the address alone.

### Removed

- **Breaking:** the RPC client extension and the account filters. The crate has no RPC client.

### Fixed

- The quotes honor the pre-activation swap address and count the host fee.
- `DynamicPosition` gives the rewards of the active bin that the program pays.
- A position that spans more than two bin arrays gets all of them.
- The transfer hook accounts are resolved with the source, destination, authority and amount of the transfer.
- `MAX_RESIZE_LENGTH` is 91, and the bin id range depends on the bin step.

## cli [0.6.0] - [PR #347](https://github.com/MeteoraAg/dlmm-sdk/pull/347)

### Added

- `create-operator-account`, `show-operator-account`, `update-dynamic-fee-parameters`, `initialize-bin-array-bitmap-extension` and `withdraw-ineligible-reward`.
- `--slippage-bps` for `swap-exact-in` and `swap-exact-out`. The default is the 1% they used before.
- `--collect-fee-mode` for `initialize-preset-parameter`, `initialize-permission-pair` and both customizable pair commands.

### Changed

- It uses `dlmm-commons` 0.4.0 and Anchor 1.2.1.
- `--priority-fee` applies to every transaction. Most commands ignored it before.
- The commands that the program admin signs print the unsigned transaction message when the wallet is not the admin.
- `sync-price` can move a disabled or not yet active pair when the wallet has the operator permission.
- The commands that create a pair print the address of a pair that already exists.
- `seed-liquidity-by-operator` exits with an error after its last retry. It exited with 0 before.

### Removed

- `create-claim-protocol-fee-operator`. The program rejects it. Use `create-operator-account`.

### Fixed

- `set-pair-status-permissionless --enable` enables the pair. It disabled it before.
- `remove-liquidity-by-price-range` sends its transactions. It only printed the positions before.
- `initialize-bin-array-with-price-range` and `initialize-position-with-price-range` use the token decimals.
- A price that is exactly on a bin gives that bin, not the next one.
- `list-all-bin-step` and `show-pair` show the base fee that the program charges, and `show-pair` lists the bins.
- `claim-fee`, `claim-reward`, `remove-liquidity` and `close-position` work for an operator of the position. The tokens and the rent go to its owner.
- The pair commands create the bitmap extension when the first bin needs it.
- The seed commands work on a pair that already has a bitmap extension, and `seed-liquidity-single-bin-by-operator` with a Token 2022 token.
- `initialize-customizable-permissionless-lb-pair` accepts a fee that needs a base fee power factor, and both customizable pair commands wrap SOL as the required balance.
- `place-limit-order` and `cancel-limit-order` take negative bin ids, in any order.
- `seed-liquidity-by-operator` follows the curve in every bin, also for small amounts.
- `swap-exact-out` works with Token 2022 tokens, and both swap commands with very large amounts.
- `add-liquidity` and `remove-liquidity` pass every bin array of a wide position, and round the percentages to the nearest basis point.
- The commands that create bin arrays set a compute limit that is high enough.
- `get-all-positions-for-an-owner` works for an owner with a limit order on the pair.
- `initialize-preset-parameter` works after a preset was closed.
- `set-pre-activation-duration` takes values above 65,535.

## @meteora-ag/dlmm [2.0.2] - [PR #346](https://github.com/MeteoraAg/dlmm-sdk/pull/346)

### Added

- `getTransferHookAccounts` returns the slices and accounts of the transfer hooks for a transfer between the pool and a wallet. Each token takes a `TransferDirection`: `"toPool"`, `"fromPool"` or `"both"`.

### Deprecated

- `getPotentialToken2022IxDataAndAccounts`. Use `getTransferHookAccounts`.

### Fixed

- Every builder resolves a transfer hook with the token accounts and the authority of the transfer. The transaction failed before when the accounts of the hook depend on them.
- `seedLiquidity` and `seedLiquiditySingleBin` pass the transfer hook accounts of both tokens where the program needs them. The transaction failed before when the quote token has a hook.
- `removeLiquidity` with `shouldClaimAndClose` closes a position that has no liquidity, fees or rewards. It threw a `TypeError` before.
- `addLiquidityByStrategyChunkable` and `initializeMultiplePositionAndAddLiquidityByStrategy2` keep every bin of the deposit range in whatever order their transactions land. The last one could shrink the position before. The transactions of `addLiquidityByStrategyChunkable` have to land in the returned order when the deposit reaches bins outside the position.
- `addLiquidityByStrategyChunkable` and `rebalancePosition` can add more bins to a position than one instruction can. The transaction failed before.
- `addLiquidityByStrategyChunkable` removes empty bins on the other side of the position when the deposit would take it past 1400 bins. The transaction failed before, although the final range fits.
- `rebalancePosition` works on a position close to 1400 bins with any `maxActiveBinSlippage`. The transaction failed before when the bins and the slippage added up to more than 1491.
- A `slippage` of 0 allows no movement of the active bin in the deposit methods and in `getAndCapMaxActiveBinSlippage`. It allowed 3 bins before, which is now only the default when `slippage` is left out.
- `addLiquidityByStrategyChunkable` works without a `slippage`. It threw `Cannot convert NaN to a BigInt` before.
- `getLimitOrder` and the other limit order reads return every amount in plain decimals. An amount below `0.000001` came back as `1e-7` before.
- `rebalancePosition` creates the bin arrays between the position and a deposit outside its range, and `addLiquidityByStrategyChunkable` no longer needs them. The transaction failed before when one of them did not exist. The quote of a simulated rebalance counts them too. `getRebalanceBinArrayIndexesAndBitmapCoverage` takes these bins as an optional last parameter, and `RebalancePosition` lists them in `expandedBinRanges`.
- `addLiquidityByWeight` and `initializePositionAndAddLiquidityByWeight` can deposit one token past the default bitmap, and every deposit creates the bitmap extension it needs. Creating the extension in an earlier transaction is no longer needed.
- `removeLiquidity` and the fee and reward claims skip the bins of a wide position that hold nothing, so a claim can take fewer transactions. They failed before when the bin array of those bins did not exist. Splitting the range by hand is no longer needed.
- `removeLiquidity` withdraws from bins past the default bitmap when the bitmap extension was created after the `DLMM` instance. It failed until `refetchStates` before.
- `addLiquidityByWeight2` deposits a single token over a range that includes the active bin. The transaction could land without a deposit before, and still can when the active bin moves after the build. It skips a bin whose share is too small for a weight, which failed the transaction, and throws `No liquidity to add` when no bin is left.
- `addLiquidityByWeight2` and `addLiquidityByStrategyChunkable` close the wrapped SOL account after a deposit without SOL, as `addLiquidityByStrategy` does. They left it open before.
- Two swaps, deposits or rebalances that use SOL can share one transaction when the wallet already has a wrapped SOL account. The second one failed before.
- `rebalancePosition` charges `rentPayer`, and `initializeMultiplePositionAndAddLiquidityByStrategy` charges `payer`, for every account they create. The owner paid for some of them before.
- `seedLiquidity` creates the quote token account of the operator when it does not exist. Creating it first is no longer needed.
- `swapQuoteExactOut` measures the price impact from the first bin that fills. It counted the empty bins before it as well.
- `quoteCreateLimitOrder` counts bin arrays from `relativeBin.activeId`, as `placeLimitOrder` does. It used the active bin of the pair before.
- `getPairPubkeyIfExists` checks that an older pair supports limit orders, when a limit order pair is asked for, and that it has the collect fee mode, when one is given. `createLbPair2` threw `Pool already exists` for a pair that differs from an older one only by these.
- `placeLimitOrder` and `quoteCreateLimitOrder` take the bins in any order. The transaction failed and the quote threw before unless they were ascending.
- `createMultiple` takes a list that repeats a pair. It threw a `TypeError` before.
- The Curve strategy deposits the whole Y amount over a range that ends at or below the active bin, including a single bin.
- `suggestBalancedYParametersFromX` of the Curve and BidAsk strategies returns a Y amount worth the X amount over any range, and never more.
- The Spot strategy finds the X amount per bin without a long loop when the price is high.
- `calculateNormalDistribution` and `calculateBidAskDistribution` center the distribution when the active bin is 0.
- The `price` of the bins in a simulated rebalance uses the same unit as the `price` of a position's bins. The `price` of the bins that the rebalance adds was adjusted for the token decimals before, which is what `pricePerToken` returns.
- `increasePositionLength` and `decreasePositionLength` return an empty array when there is nothing to change. They returned `undefined` before.
- An account that is not initialized is read as missing: a bitmap extension, a bin array, a token badge, a pair, or the extra account list of a transfer hook. `DLMM.create`, `createMultiple`, `refetchStates` and the deposits threw or left out its creation before. `chunkedGetMultipleAccountInfos` returns `exists: false` for every account the System Program owns, which includes a wallet.

## cli [0.5.5] - [PR #346](https://github.com/MeteoraAg/dlmm-sdk/pull/346)

### Fixed

- `swap-exact-out` allows an input of up to 1% above the quote. It added the swap fee, which the quoted input already includes, before the 1%.
- The commands read a bitmap extension that is not initialized as missing.

## commons [0.3.5] - [PR #346](https://github.com/MeteoraAg/dlmm-sdk/pull/346)

### Fixed

- `quote_exact_out` returns the protocol fee that the program charges when the output is rounded. It could be one unit too low when the fee is on the output, and too high when the fee is on the input. The input and output amounts were right.

## @meteora-ag/dlmm [2.0.1] - [PR #342](https://github.com/MeteoraAg/dlmm-sdk/pull/342)

### Changed

- `package.json` has a description, homepage, bugs, keywords, dual `exports`, and `publishConfig.access`.

### Removed

- Moved `express` to `devDependencies`. Only the unpublished quote server imports it.
- The published package no longer includes source maps.

### Fixed

- The published package includes the ISC `LICENSE` file.
- The published package includes `CHANGELOG.md`.

## @meteora-ag/dlmm [2.0.0]

### Added

- Added a client generated from the program IDL with Codama, exported next to `DLMM`. For each instruction of the program it has a builder and a parser (`get<Name>Instruction`, `parse<Name>Instruction`), for each account a decoder and fetchers (`decode<Name>`, `fetch<Name>`, `fetchAll<Name>`), and for each event a decoder, with the program's errors as `LB_CLMM_ERROR__<NAME>`.
- Added the types `DlmmRpc`, `ProgramAccount`, `Cluster`, `TAddLiquidityParams` and `TAddLiquidityParamsByStrategy`, the constants `DEFAULT_ADDRESS`, `NATIVE_MINT` and `LAMPORTS_PER_SOL`, and the function `getProgramAddress`.
- Added `findBinsBelowMinimumLiquidity`. It returns the bins of a deposit that program 0.13.1 rejects because the position's liquidity share in the bin would stay below `MINIMUM_LIQUIDITY`, counting the composition fee of a deposit into the active bin. In a bin without liquidity, that is a deposit worth less than one base unit of token Y. The strategy deposit methods send a deposit as given, so call it first to warn before sending.

### Changed

- The SDK is built on `@solana/kit`, which is a peer dependency.
- The builders no longer add compute budget instructions. The caller sets the compute unit limit on the transaction message.
- The account and parameter types are the generated ones, under the same names. `Option` fields of decoded accounts are Kit `Option` values.
- `ProgramStrategyType` is the program's strategy type enum, a value as well as a type, for example `ProgramStrategyType.SpotOneSide` for `getAddLiquidityByStrategyOneSideInstruction`.

### Removed

- Removed `createProgram`, `decodeAccount`, `parseLogs`, `getEstimatedComputeUnitIxWithBuffer`, `getEstimatedComputeUnitUsageWithBuffer` and the `ClmmProgram` type.
- Removed the `program` property of `DLMM`. `DLMM` has `rpc` and `programAddress`.
- Removed the dependencies `@coral-xyz/anchor`, `@coral-xyz/borsh`, `@solana/web3.js`, `@solana/spl-token`, `@solana/buffer-layout` and `bn.js`.

### Fixed

- The TypeScript declaration build includes Node types, so Codama's generated `process.env` checks typecheck.
- `setPairStatus` passes the operator account of the signer, which the program requires. It could not build the instruction before.
- `createLbPair` looks for an existing pair in the program that `opt` names. It looked in the default program before.
- `isSwapDisabled` compares the current point with the activation point as numbers. It compared their decimal strings before, which gave the wrong answer when the two had a different number of digits.
- `getTokenDecimals` and `getTokenBalance` read Token 2022 mints and token accounts. They threw for them before.
- `simulateRebalancePosition` and `simulateRebalancePositionWithBalancedStrategy` count the rent of the bin array bitmap extension only when the rebalance needs the extension and it does not exist yet. They counted it for every rebalance before.
- `simulateRebalancePosition` and `simulateRebalancePositionWithBalancedStrategy` follow the program's math: the deposit into the active bin with its composition fee, withdrawals by liquidity share, fee and reward claims on every bin the rebalance changes, and the resize of the position, also after a withdrawal only. They read the bins a deposit adds to the position, which other positions may hold liquidity in. They took those bins as empty before.
- `simulateRebalancePositionWithBalancedStrategy` claims fees only when the position's fee owner is unset or is the owner, which the program requires, and redeposits the fees only when it claims them. It deposits into exactly the position width. It deposited into one bin more than an even width before.
- `rebalancePosition` passes the reward accounts the program needs to claim rewards. It failed on pairs with an initialized reward before.
- `rebalancePosition` compares the deposit limit with the amount including the transfer fee and the withdraw limit with the amount excluding it, as the program does, and wraps the most SOL the deposit can take.
- `rebalancePosition` and `addLiquidityByStrategyChunkable` at slippage 100, where the deposit has no limit, wrap the token X the deposit takes when the active bin falls by `maxActiveBinSlippage`, less the token X a rebalance withdraws from the position. They wrapped the amount at the current active bin before, and the transfer failed when the active bin fell.
- `rebalancePosition`, `addLiquidityByStrategyChunkable` and `placeLimitOrder` with `relativeBin` also pass the bin arrays the active bin can move to within `maxActiveBinSlippage`, when they exist. This includes the bin arrays that a remove range with an open end can reach. The program rejected the transaction when the active bin moved into another bin array before. Each of these bin arrays is one more account in the instruction, so the transaction can be larger than before.
- `rebalancePosition` and `placeLimitOrder` create a bin array whose address holds lamports but no bin array. They took any account at that address for the bin array before, and the program could not load it.
- `simulateRebalancePosition` keeps the open end of a withdraw range, a `minBinId` or `maxBinId` of `null`, so the program resolves it with the active bin when the rebalance runs. It replaced the open end with the active bin at simulation before.
- `suggestBalancedXParametersFromY` of the Spot, Curve and BidAsk builders counts the ask bins from the bin above the active bin when token X does not take the active bin, so the token X side is worth the token Y amount. Curve and BidAsk counted from the active bin before, and Curve returned twice the amount for a single ask bin.
- The Curve strategy puts all of token X into the bin when its ask side is a single bin above the active bin. It threw a division by zero before, for example in `simulateRebalancePositionWithBalancedStrategy` on a position of 3 or 4 bins.
- `suggestBalancedXParametersFromY` of the Curve builder sets the slope before the base, so the token X side is never worth more than the token Y amount. For a small amount the slope rounded to zero before, and every ask bin took the whole base.
- `getAutoFillAmountByRebalancedPosition` returns 0 when the side to fill has no bin in the position. It threw when the active bin was the first bin of the position before.
- `swapQuoteExactOut` counts a bin when the bin takes input, and adds the rounding of the exact amount out to the protocol fee only when the fee is not on the input, as the program does.
- `syncWithMarketPrice` passes the bin arrays that hold the active bin and the target bin, and the bitmap extension when either is outside the default bitmap. It could pass a bin array that does not exist or leave out the extension before, and the program rejected the instruction.
- `canSyncWithMarketPrice` checks what the program checks: no liquidity between the active bin and the target bin. It refused any move while the active bin array held liquidity before.
- `placeLimitOrder` takes the tokens from the token account of the sender, which the program transfers from. It used the token account of the owner before, which failed when the owner was not the sender.
- `cancelLimitOrder` sends the bin ids in increasing order, which the program requires.
- Reading a limit order no longer throws a division by zero when the order's bin has no processed amount left.
- `initializePositionByOperator` sends the position width it derives the position with, and the token X program for the owner's token X account. It always sent 70 and the token Y program before.
- `getPosition`, `getPositionsByUserAndLbPair` and the other position readers report the liquidity mining reward the program pays, from the current pair state. They divided the reward accrued since the last update by 15 before.
- `getLbPairLockInfo` reads only positions and handles pairs without rewards. It threw on pairs with limit orders or a bitmap extension, and on pairs without rewards, before.
- `removeLiquidity` sent by a position operator pays fees and rewards to the owner's token accounts, which the program requires. `skipUnwrapSOL: true` skips the unwrap.
- `claimSwapFee`, `claimLMReward` and the other claim builders pay fees to the position's fee owner, or to the owner when there is none, and rewards to the owner, which the program requires when an operator claims. They paid the signer before.
- `claimSwapFee`, `claimAllSwapFee` and `claimAllRewardsByPosition` close the signer's wrapped SOL account only when the fees go to the signer. They failed for positions with another fee owner on SOL pairs before.
- `increasePositionLength` extends a position up to the maximum length. It capped the added length at the amount over the maximum before.
- `seedLiquidity` initializes each bin array once and counts each once in `costBreakdown`.
- `toAmountBidSide`, `toAmountAskSide` and `toAmountBothSide` use the program's integer math, and `toAmountBothSide` takes the transfer fee off the totals as the program does. `toAmountsBothSideByStrategy` takes `singleSidedX`, which picks the side of the active bin as in the program.
- `calculateSpotDistribution` adds the whole remainder, so a one-sided distribution adds up to 10,000 bps.
- `quoteCreatePosition` and `quoteExtendPosition` quote the rent the program charges. `BIN_ARRAY_BITMAP_FEE` is the rent of the whole extension account, and `calculatePositionSize` includes the account discriminator.
- `quoteExtendPosition` counts the bin arrays of the bins the extension adds on the upper side. It counted only those of the current range before.
- `addLiquidityByWeight2` leaves the caller's `xYAmountDistribution` intact. It emptied it before.
- `getBins` reads a cached upper bin array when the range is inside one bin array.
- `getBinIdFromPrice` returns the bin's id for a price that is a bin's price. Rounding could return the next bin before.
- `getMaxPriceInBinArrays` returns the price of the highest bin with token X to buy, ask-side limit orders included, and `null` when there is none. It returned "NaN" when no bin held token X, and divided the bin price by 2^64 - 1, before.
- `swapQuote`, `swapQuoteExactOut`, `getDynamicFee` and `getEmissionRate` use the cluster clock read with the pair state, as the program does. They used the machine's clock before, which gave a different variable fee when the two clocks differed. `refetchStates` reads a newer clock.

### Breaking Changes

- Every function that took or returned a type of `@solana/web3.js`, `@coral-xyz/anchor`, `@solana/spl-token` or `bn.js` has a new signature:
  - `DLMM.create`, `DLMM.createMultiple` and the static readers take a Kit RPC (`DlmmRpc`) in place of a `Connection`. Reads use the default commitment of the RPC.
  - Keys are an `Address` in place of a `PublicKey`. Values of 64 bits or wider are a `bigint` in place of a `BN`. Values of 32 bits or narrower, such as bin ids, bin step, base factor, fee basis points, `bps` in `removeLiquidity` and `allowedSlippage` in `swapQuote` and `swapQuoteExactOut`, are a `number`.
  - Mints are the `Account<Mint>` of `@solana-program/token-2022`.
  - The `derive*` functions are async and take the program address.
- The builders return `{ instructions }`, the Kit instructions of one transaction, in place of a `Transaction`. A builder that returned `Transaction[]` returns `{ instructions }[]`, and response objects that held transactions or `TransactionInstruction`s hold `{ instructions }` and Kit `Instruction`s. The caller sets the fee payer and the lifetime, signs and sends.
- A builder parameter whose account signs is a `TransactionSigner`, which the builder attaches to its instructions. Every other key is an `Address`. `positionKeypairGenerator` returns `TransactionSigner`s.
- `setActivationPoint`, `setPairStatus`, `decreasePositionLength`, `increasePositionLength` and `rebalancePosition` take the signer the program requires: the pool creator, a signer with an operator account, or the position owner. They used to take it from the pair or position state, where it could not sign.
- `addLiquidityByStrategy`, `addLiquidityByStrategyChunkable`, `addLiquidityByWeight` and `addLiquidityByWeight2` take `TAddLiquidityParamsByStrategy` or `TAddLiquidityParams`, where `positionPubKey` is the `Address` of an existing position. The `initializePosition*` builders take it as a `TransactionSigner`.
- `placeLimitOrder` takes its `params` as `PlaceLimitOrderParamsArgs`, so `relativeBin` can be `null`, a value or an `Option`.
- `placeLimitOrder` takes `owner` as an `Address`, as the owner does not sign. The tokens come from `sender`, and `payer` pays for the accounts the order creates.
- `getMaxPriceInBinArrays` returns a `Promise<string | null>`.
- The `RebalancePosition` constructor takes the pair address and the program address after `currentTimestamp`. `RebalancePosition.create` passes them.
- `simulateRebalancePosition` throws for a withdraw range with both `minBinId` and `maxBinId` `null`, which the program rejects. It withdrew from the active bin before.
- `DLMMError` takes the transaction message as a second argument with the error of a failed transaction, and names the error only when the instruction that failed is a DLMM instruction. `new DLMMError(code)` is unchanged.
- `canSyncWithMarketPrice` is async and returns a `Promise<boolean>`.
- `syncWithMarketPrice` no longer throws when there is liquidity between the active bin and the market price bin. The program rejects the instruction instead.
- The `DLMM` constructor takes `(pubkey, rpc, programAddress, ...)` in place of `(pubkey, program, ...)`. `Opt.programId` is renamed `programAddress`.
- `getOrCreateATAInstruction` requires the token program and `payer`, a `TransactionSigner`, and no longer takes `allowOwnerOffCurve`. `unwrapSOLInstruction` is async.
- `calculateTransferFeeIncludedAmount` and `calculateTransferFeeExcludedAmount` take the epoch as a `bigint`.
- `getBinArrayInfoForNonContiguousBinIds` and `getRebalanceBinArrayIndexesAndBitmapCoverage` return `null` for the bin array bitmap extension when the bins need none, in place of the program ID. `CreateRebalancePositionParams` takes `rpc` in place of `program`.

## @meteora-ag/dlmm [1.9.16]

### Added

- Added the `wrappingSubU128` math helper.
- Added `MINIMUM_LIQUIDITY`, the program's minimum liquidity share per position in a bin.
- `seedLiquidity` takes an optional `throwOnBinBelowMinimumLiquidity` parameter. When it is `true`, the function throws for a bin whose deposit would be below `MINIMUM_LIQUIDITY`, instead of moving its amount to the last bin.

### Changed

- Updated the IDL to DLMM program 0.13.1. The SDK's IDL keeps the `LimitOrderBinData` type, which the program's 0.13.1 IDL leaves out.
- `LBCLMM_PROGRAM_IDS.localhost` is now `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`, the program ID of local builds since program 0.13.0.

### Fixed

- `swapQuote` and `swapQuoteExactOut` split fees as program 0.13.1 does: in a bin where the swap fills no limit order, the protocol takes the limit order part of the fee, and in a bin where nothing is filled, the protocol takes the whole fee.
- Position fees and rewards use wrapping u128 subtraction, as the program does, so they stay correct after a bin's fee or reward accumulator wraps around.
- `seedLiquidity` leaves out bins whose deposit would be below `MINIMUM_LIQUIDITY`, which program 0.13.1 rejects, and deposits their amount into the last bin with the rest of the leftover, so the whole seed amount is still deposited. It throws if the amount left for the last bin is itself below `MINIMUM_LIQUIDITY`.

### Breaking Changes

- `splitFee` takes a new `hasLimitOrderOut` parameter.
- `getPairPubkeyIfExists` looks for a limit order pair when `concreteFunctionType` is not given, since program 0.13.1 no longer creates liquidity mining pairs. Pass `ConcreteFunctionType.LiquidityMining` to find a liquidity mining pair.

## cli [0.5.4]

### Added

- Added the `--fail-on-bin-below-minimum-liquidity` flag to `seed-liquidity-by-operator`. With it, the command fails for a bin whose deposit would be below the program's minimum liquidity, instead of moving its amount to the last bin.

### Removed

- Removed the `withdraw-protocol-fee` command. The program no longer has the instruction.
- Removed the `initialize-reward`, `fund-reward` and `update-reward-duration` commands. The program deprecated liquidity mining and rejects these instructions.

### Fixed

- `close-operator-account` sends the rent to the program admin, which the program now requires.
- `seed-liquidity-by-operator` picks the decompress multiplier as the TypeScript SDK does, so bins holding less than one whole token are no longer rejected.
- `seed-liquidity-by-operator` leaves out bins whose deposit would be below the program's minimum liquidity, as `seedLiquidity` does, and deposits their amount into the last bin. The command fails before sending anything if the amount left for the last bin is itself below the minimum.
- `seed-liquidity-by-operator` signs with the base keypair when it creates positions, so a base keypair other than the wallet works.

## commons [0.3.4]

### Added

- Added `ADMIN`, the program admin.

### Changed

- `SLOT_BUFFER` is 18000, matching the program's 200ms slot assumption. The slot durations derived from it double.

### Fixed

- `quote_exact_in` and `quote_exact_out` split fees as program 0.13.1 does, and partially fill a bin whose full input exceeds `u64` instead of failing.
- `DynamicPosition` computes pending fees and rewards with wrapping arithmetic, as the program does.

## @meteora-ag/dlmm [1.9.15]

### Added

- Adds support for the Token-2022 [ScaledUiAmount](https://solana.com/docs/tokens/extensions/scaled-ui-amount) extension. Scaled prices and amounts are exposed in new fields and new methods. No existing field or method changes its value.
  - New methods: `getScaledUiAmountMultiplier`, the `TokenScale` class, `DLMM.fromPricePerLamportScale` and `DLMM.toPricePerLamportScale`.
  - New fields: `pricePerTokenScaled` on `BinLiquidity` and `PositionBinData`, plus a `*Scaled` copy of each amount and fee field on `PositionBinData` and `PositionData`. They equal the raw values when a mint has no extension.

## @meteora-ag/dlmm [1.9.14]

### Added

- Added `getBinArraysRequiredByPositionRange2`, which returns the exact contiguous set of bin arrays covering a bin ID range. Unlike the deprecated `getBinArraysRequiredByPositionRange`, it no longer over-includes an extra trailing bin array which suitable for v2 liquidity transactions (e.g. `addLiquidity2`, `removeLiquidity2`, `claimFee2`, etc).

### Deprecated

- Deprecated `getBinArraysRequiredByPositionRange`; use `getBinArraysRequiredByPositionRange2` instead. Keep the old helper only when manually constructing v1 liquidity transactions (e.g. `addLiquidity`, `removeLiquidity`, `claimFee`, etc).

## @meteora-ag/dlmm [1.9.13]

### Added

- Added `getPositionsByUserAndTokenAddress` static method to retrieve a user's positions across all DLMM pools that contain a given token mint (as either `tokenXMint` or `tokenYMint`).
- Added `getLimitOrdersByUserAndTokenAddress` static method to retrieve a user's limit orders across all DLMM pools that contain a given token mint (as either `tokenXMint` or `tokenYMint`), grouped by LB pair. Also exported a new `LimitOrderInfo` type.

## @meteora-ag/dlmm [1.9.12] - [PR #298](https://github.com/MeteoraAg/dlmm-sdk/pull/298)

### Fixed

- Fixed Bid Ask `findX0AndDeltaX` hangs JS thread due to extremely high probe count
- Revert #297 due to Tx exceeding CU limit in first rebalance transaction

## @meteora-ag/dlmm [1.9.11] - [PR #297](https://github.com/MeteoraAg/dlmm-sdk/pull/297)

### Fixed

- Fixed bin array account evaluation not including bin slippage bins

## @meteora-ag/dlmm [1.9.10] - [PR #293](https://github.com/MeteoraAg/dlmm-sdk/pull/292)

### Fixed

- Fixed a missing Rent account in all `initializeBinArrayBitmapExtension` callsites, which caused failures in `chunkDepositWithRebalanceEndpoint`, `seedLiquidity`, `seedLiquiditySingleBin`, `syncWithMarketPrice`, `rebalancePosition`, and `placeLimitOrder` when the pool traded outside the default bin array bitmap.

## @meteora-ag/dlmm [1.9.9] - [PR #293](https://github.com/MeteoraAg/dlmm-sdk/pull/290)

### Fixed

- Fixed `cancelLimitOrder` to ensure both owner token X and Y ATAs exist.

## cli [0.6.3] [PR #273](https://github.com/MeteoraAg/dlmm-sdk/pull/273)

### Added

- Added `place_limit_order` command to place limit orders
- Added `cancel_limit_order` command to cancel existing limit orders
- Added `close_limit_order_if_empty` command to close empty limit order account
- Added `get_limit_orders` command to query limit orders for a user on a specific pair
- Added `set_permissionless_operation_bits` command to set operation bits on a position

## commons [0.3.3] [PR #273](https://github.com/MeteoraAg/dlmm-sdk/pull/273)

### Added

- Added `DynamicPosition` in `dynamic_position.rs` to support parsing on position account
- Added `LimitOrder` in `limit_order.rs` to support parsing on limit order account

### Changed

- `quote_exact_in()` and `quote_exact_out()` now support limit order liquidity

## @meteora-ag/dlmm [1.9.8] - [PR #273](https://github.com/MeteoraAg/dlmm-sdk/pull/273)

### Added

- Added function `placeLimitOrder` to place a new limit order. Only applicable for pair with function type of LimitOrder.
- Added function `cancelLimitOrder` to cancel an existing limit order.
- Added function `closeLimitOrderIfEmpty` to close a limit order if it's empty.
- Added function `enablePositionPermissionlessClaimFee`. This allow non position owner to invoke claim fee instruction for other's position.
- Added function `getLimitOrderByUserAndLbPair` to get all limit orders of a user for a given pair.
- Added function `getLimitOrder` to get limit order data by limit order pubkey.
- Added function `addLiquidityByWeight2` which support token 2022 add liquidity by weight.
- Added function `quoteCreateLimitOrder` which returns the cost for creating a Limit Order

### Breaking Changes

- Added `concreteFunctionType`, `collectFeeMode` parameters in `createCustomizablePermissionlessLbPair` function. This allow user to create pair with function of LimitOrder or LiquidityMining and collect fee in InputToken, or TokenY (single sided fee).
- Added `concreteFunctionType`, `collectFeeMode` parameters in `getPairPubkeyIfExists` function. This allow user to query existing pair with addition filter of function type and collect fee mode.

### Removed

- `Position` type (v1) removed, there's no more v1 position on chain anymore.
- `updateBinArray` function removed since it's not used anywhere.

### Changes

- Update logic of `swapQuote` and `swapQuoteExactOut` to limit order and collect fee mode.
- `swapExactOutQuoteAtBin` function's 'amountIn` now include fee.

## @meteora-ag/dlmm [1.9.7] - [PR #286](https://github.com/MeteoraAg/dlmm-sdk/pull/286)

### Fixed

- Allow `dlmm.simulateRebalancePosition` on single bin

## @meteora-ag/dlmm [1.9.6] - [PR #285](https://github.com/MeteoraAg/dlmm-sdk/pull/285)

### Fixed

- isSwapDisabled for missing pair types (`CustomizablePermissionless`)
- Add missing `PairType`: `CustomizablePermissionless` `PermissionlessV2`

## @meteora-ag/dlmm [1.9.5] - [PR #282](https://github.com/MeteoraAg/dlmm-sdk/pull/282)

### Added

- Added `getOracle` function to fetch oracle account for TWAP.
- Added `increaseOracleLength` function to increase oracle length.

## @meteora-ag/dlmm [1.9.4] - [PR #272](https://github.com/MeteoraAg/dlmm-sdk/pull/272)

### Fixed

- Fixed `removeLiquidity` with `shouldClaimAndClose` failing to close position when bins have unclaimed fees but no remaining liquidity.

## @meteora-ag/dlmm [1.9.3] - [PR #262](https://github.com/MeteoraAg/dlmm-sdk/pull/262)

### Added

- Added `chunkedGetMultipleAccountsInfo` helper function to fetch program accounts in chunks, improving reliability for large account queries.

## @meteora-ag/dlmm [1.9.2] - [PR #265](https://github.com/MeteoraAg/dlmm-sdk/pull/265)

### Fixed

- Fixed `createCustomizablePermissionlessLbPair` and `createCustomizablePermissionlessLbPair2` to include pre instructions for creating user token accounts.

## @meteora-ag/dlmm [1.9.1] - [PR #263](https://github.com/MeteoraAg/dlmm-sdk/pull/263)

### Added

- Added `functionType` parameter to `createCustomizablePermissionlessLbPair` and `createCustomizablePermissionlessLbPair2`. No breaking change to the interface.

### Changed

- Changed `admin` to `signer` in `setActivationPoint`, `setPairStatusPermissionless` and `setPairStatus`.
- Changed `rewardPerTokenStored` to `functionBytes`
- Added `rent` account to `createEmptyPosition`, `initializePositionAndAddLiquidityByStrategy`, `initializePositionAndAddLiquidityByWeight` and `createInitAndExtendPositionIx`

### Removed

- Removed `amountXIn` and `amountYIn` from bin state

## @meteora-ag/dlmm [1.9.0] - [PR #260](https://github.com/MeteoraAg/dlmm-sdk/pull/260)

### Added

- Added `binDeltaToMinMaxBinId` helper function. To have a canonical conversion from binDelta to minBinId and maxBinId

### Fixed

- Fixed `simulateRebalancePosition` to account for when the activeBinArray has not been initialized.

## @meteora-ag/dlmm [1.8.0] - [PR #231](https://github.com/MeteoraAg/dlmm-sdk/pull/231)

### Added

- Added `initializeMultiplePositionAndAddLiquidityByStrategy2` function. It should improve transaction landing by allowing parallel execution of returned transaction's instructions. However, the drawback is the function will only expand position up to 525 bins, and chunk the remaining bins into another position with 525 bins again, and so on. This is due to transaction size limitation.

## @meteora-ag/dlmm [1.7.6] - PR 250

### Fixed

- Fixed modern esm and old commonjs import compatibility

## cli [0.5.2] - PR #251

### Fixed

- Fixed `fetch_quote_required_accounts` zero copy account deserialization

## commons [0.3.2] - PR 249

### Fixed

- Fix rust quote infinite loop

## @meteora-ag/dlmm [1.7.5] - PR 244

### Fixed

- Fixed wrapping more SOL than required during add liquidity

## @meteora-ag/dlmm [1.7.4] - PR 235

### Added

- Added exports for `accountFilters`

## @meteora-ag/dlmm [1.7.3] - PR 240

### Fixed

- Fixed `getPairPubkeyIfExists` return same pair pubkey for different baseFeeFactor

## @meteora-ag/dlmm [1.7.2] - PR #239

### Fixed

- Reduced pending fee / reward value computed due to ghost bin

## @meteora-ag/dlmm [1.7.1] - PR #237

### Fixed

- Inconsistent bid ask liquidity shape

## @meteora-ag/dlmm [1.7.0] - PR #233

### Changed

- update `removeLiquidity` to have a new `skipUnwrapSOL` boolean flag that indicates whether to skip unwrapping SOL. Enable this when using zap-sdk to ensure accuracy in SOL zap out amount when SOL is the in token

## @meteora-ag/dlmm [1.6.0] - PR #229

### Changed

- update `initializeMultiplePositionAndAddLiquidityByStrategy` to include `initializeAtaIxs` so that create ATA instructions don't need to be include in every rebalance transactions

## @meteora-ag/dlmm [1.6.0] - PR #196

### Changed

- Update anchor to `0.31.0`
- Decreased `MAX_CLAIM_ALL_ALLOWED` from `3` to `2`. This decreased the chunked claim instruction from 3 to 2 per transaction.

### Added

- Added `getPositionRentExemption` function. It return minimum balance required to pay for a position account for rent exemption.
- Added `getPositionExpandRentExemption` function. It return minimum balance required to pay for a position account expansion for rent exemption.
- Added `quoteExtendPosition` function. It return minimum balance required to pay for rent exemption for the given position expansion and bin array accounts to cover the expanded position range.
- Added `decreasePositionLength` function. It return transaction to shrink an expanded position. The rent is not returned upon decrement, but returned when the position is closed.
- Added `increasePositionLength` function. It return transaction to expand a position up to maximum 1400 bins.
- Added `simulateRebalancePosition` function. It return a locally simulated rebalanced position, and required parameters for on chain rebalancing.
- Added `createExtendedEmptyPosition` function. It return transaction to create an empty position with maximum 1400 bins.
- Added `simulateRebalancePositionWithStrategy` function. It return a locally simulated rebalanced position with current price rebalanced to the center of the position.
- Added `rebalancePosition` function. It return instructions to rebalance a position.
- Added `initializeMultiplePositionAndAddLiquidityByStrategy` function. It allow user to initialize multiple extendable positions that cover wide bin range without chainsaw issue.
- Added `addLiquidityByStrategyChunkable` function. It allow user to add liquidity to single extendable positions that cover wide bin range without chainsaw issue.

### Changed

- `removeLiquidity` function. It will chunk the bin range into multiple remove liquidity transactions if it exceed max size. The return type changed from `Promise<Transaction>` to `Promise<Transaction[]>`.
- `claimLMReward` function. It will chunk the bin range into multiple claim reward transactions if it exceed max size. The return type changed from `Promise<Transaction>` to `Promise<Transaction[]>`.
- `claimSwapFee` function. It will chunk the bin range into multiple claim swap fee transactions if it exceed max size. The return type changed from `Promise<Transaction>` to `Promise<Transaction[]>`.
- `quoteCreatePosition` function. It return cost for position creation cost, realloc position cost and initialize bitmap extension.

## cli [0.5.1] - PR #196

- Added `sync_price` command.

## dlmm_interface [Removed]

- Removed since anchor now support generation of program CPI types using `declare_program!`.
- For integrators using lower version of anchor, you may use [anchor_gen](https://github.com/saber-hq/anchor-gen) to generate program CPI types.
- For rust client, you may import the types generated using `declare_program!` from `commons`.

## @meteora-ag/dlmm [1.5.5] - PR #227

### Fix

- fix export helpers function for position

## @meteora-ag/dlmm [1.5.4] - PR #220

### Fixed

- fix `swapQuote` price impact should be absolute

## cli [0.5.1] - PR #215

### Fixed

- Fix swap bin array account ordering and account fetching

## common [0.3.1] - PR #215

### Fixed

- Fix swap quote

## @meteora-ag/dlmm [1.5.3] - PR #211

### Fixed

- fix `getBinsBetweenLowerAndUpperBound` when bin Array not found

## @meteora-ag/dlmm [1.5.2] - PR #209

### Fixed

- `seedLiquiditySingle` used wrong token program for token2022

## @meteora-ag/dlmm [1.5.1] - PR #205

### Fixed

- `seedLiquidity` find optimal decompress multiplier
- Minor bug fix

## @meteora-ag/dlmm [1.5.0] - PR #201

### Changed

- `seedLiquidity` now return `costBreakdown` field for account rental in `SeedLiquidityResponse`.
- `seedLiquiditySingleBin` now return `SeedLiquiditySingleBinResponse` instead of `TransactionInstruction[]`. `SeedLiquiditySingleBinResponse` has `costBreakdown` field for account rental.

### Fixed

- Fixed `POSITION_FEE` and `BIN_ARRAY_FEE` account rental cost constant.

## @meteora-ag/dlmm [1.4.11] - PR #195

### Fixed

- Fixed all claim method not working if position no liquidity

## @meteora-ag/dlmm [1.4.10] - PR #194

### Fixed

- Fixed `createClaimBuildMethod` return undefined;

## @meteora-ag/dlmm [1.4.9] - PR #193

### Fixed

- Fixed readme `Remove Liquidity` section

## @meteora-ag/dlmm [1.4.8] - PR #192

### Fixed

- Fixed `getPositionsByUserAndLbPair` assertion

## @meteora-ag/dlmm [1.4.7] - PR #191

### Fixed

- Fixed `seedLiquiditySingleBin` create token account for position owner token proof.
- FIxed `syncWithMarketPrice` not initializing bitmap extensions if needed

## @meteora-ag/dlmm [1.4.6] - PR #190

### Fixed

- Fixed `seedLiquiditySingleBin` function

## @meteora-ag/dlmm [1.4.5] - PR #162

### Changed

- `calculateFeeInfo` added new optional `baseFeePowerFactor` parameter

#### Breaking

- `getPairPubkeyIfExists` added new `baseFeePowerFactor` parameter
- `getAllPresetParameters` now return `presetParameter` and `presetParameter2` accounts instead of only `presetParameter`
- `removeLiquidity`, `binIds` parameter has been replaced by `fromBinId` and `toBinId` which represent the bin range to be removed

- `toAmountsBothSideByStrategy`, `fromWeightDistributionToAmount`, `toAmountBothSide` added `mintX`, `mintY` and `clock` parameters
- `toAmountAskSide` added `mintX` and `clock` parameters
- `toAmountBidSide` added `mintX` and `clock` parameters

- Rename `LBCLMM_PROGRAM_IDS` to `DLMM_PROGRAM_IDS`
- `computeBaseFactorFromFeeBps` return `baseFactor` + `baseFeePowerFactor` instead of only `baseFactor`

### Added

- `createCustomizablePermissionlessLbPair2`, similar as `createCustomizablePermissionlessLbPair` but support token 2022.
- `createLbPair2`, similar as `createLbPair` but support token 2022. It require `PresetParameter2` account instead of `PresetParameter` which allow pool to have higher base fee.
- `closePositionIfEmpty`. Will close the position only if it's empty, else do nothing.

- `derivePresetParameterWithIndex`. Used to derive `PresetParameter2` account for `createLbPair2`
- `deriveLbPairWithPresetParamWithIndexKey`. Used to derive `LbPair` account for `createLbPair2` using `PresetParameter2` account
- `deriveTokenBadge`. Used to derive `TokenBadge` account for whitelisted token2022 mint.

- `getTokenProgramId` to return token X and token Y program id for the pair

- `getBinArrayIndexesCoverage` to return bin array indexes required for the given bin range
- `getBinArrayKeysCoverage` to return bin array addresses required for the given bin range
- `getBinArrayAccountMetasCoverage` to return bin array account metas required for the given bin range

- `getExtraAccountMetasForTransferHook` to return extra account metas required for transfer hook
- `calculateTransferFeeIncludedAmount` to calculate transfer fee included amount for token2022
- `calculateTransferFeeExcludedAmount` to calculate transfer fee excluded amount for token2022

### Deprecated

- `initializePositionAndAddLiquidityByWeight`. Use `initializePositionAndAddLiquidityByStrategy` instead which support both token and token 2022 program.
- `addLiquidityByWeight`. Use `addLiquidityByStrategy` instead which support both token and token2022.

### Removed

- `getWithdrawSingleSideAmount`. Unused.
- `createPermissionLbPair`. Admin-only function.
- `findSwappableMinMaxBinId`. Unused anymore.

## cli [0.5.0]

### Changed

- File structure refactoring
- Switched all the existing functions to support token 2022

### Changed

- `seed_liquidity` doesn't require file snapshot to support resume anymore

### Removed

- `seed_liquidity` and `seed_liquidity_single_bin`. Please use `seed_liquidity_by_operator` and `seed_liquidity_single_bin_by_operator`

### Added

- Admin function `initialize_token_badge` to initialize token badge for token 2022

## lb_clmm [0.7.0]

- DEPRECATED. Use `dlmm_interface` for types and `commons` for related account functions.

## dlmm_interface [0.9.0]

- Program interface generated using `solores`

## commons [0.3.0]

- Added token 2022 supportive functions.
- Added position account supportive functions.

## @meteora-ag/dlmm [1.4.2] - PR #183

### Added

- Add `getCustomizablePermissionlessLbPairIfExists` function to fetch existing customizable permissionless LB pair

### Changed

- remove CU estimation for `seedLiquidity`

### Fixed

- Fix incorrect enable/disable mapping in `setPairStatusPermissionless`

## @meteora-ag/dlmm [1.4.1] - PR #182

### Changed

- Update readme to include `claimFee`

## @meteora-ag/dlmm [1.4.0] - PR #181

### Changed

- Revamp StrategyType, now only have `StrategyType.Spot`, `StrategyType.BidAsk` & `StrategyType.Curve`

## @meteora-ag/dlmm [1.3.16] - PR #179

### Changed

- Add `feeOwner`, `operator`, `lockReleasePoint`, `shouldSeedPositionOwner`, `txPayer` parameters for `seedLiquidity` function

## @meteora-ag/dlmm [1.3.16] - PR #179

### Changed

- Add `feeOwner`, `operator`, `lockReleasePoint`, `shouldSeedPositionOwner`, `txPayer` parameters for `seedLiquidity` function

## @meteora-ag/dlmm [1.3.15] - PR #173

### Added

- Add param `enablePoolOnOffControl` to `createCustomizablePermissionlessLbPair` function.
- Add `setPairStatusPermissionless` function. This require pool field `creator_pool_on_off_control` to be true and pair type is `CustomizablePermissionless`. Pool creator can enable/disable the pair anytime before the pool is opened / activated. Once the pool activation time is passed, the pool creator can only enable the pair. Useful for token launches which do not have fixed activation time.

## cli [0.4.2] - PR #173

- Add param `creator_pool_on_off_control` to `InitializeCustomizablePermissionlessLbPair` function.
- Add `set_pair_status_permissionless` function.

## @meteora-ag/dlmm [1.3.14] - PR #167

### Added

- Add param `maxExtraBinArrays` to `swapQuote` and `swapQuoteExactOut` functions.

## @meteora-ag/dlmm [1.3.13] - PR #166

### Added

- Add `ts-client` function `getLbPairLockInfo`.

## @meteora-ag/dlmm [1.3.12] - PR #161

### Added

- Remove `@solana-developers/helpers` dependency.

## cli [0.4.1] - PR #160

### Added

- Add admin commmand `set_pair_status`.

### Removed

- Removed admin command `toggle_pair_status`.

## @meteora-ag/dlmm [1.3.11] - PR #160

### Added

- Add admin function `setPairStatus`.

## @meteora-ag/dlmm [1.3.10] - PR #159

### Changed

- Bump DLMM IDL to 0.8.5.
- Update `lb_clmm.so` artifact.
- Update function `createCustomizablePermissionlessLbPair` to use account `userTokenY`.

### Removed

- Removed account `rent` in function `createCustomizablePermissionlessLbPair`.

## @meteora-ag/dlmm [1.3.9] - PR #145

### Fixed

- Remove Strategy `SpotOneSide`, `CurveOneSide` & `BidAskOneSide`

## @meteora-ag/dlmm [1.3.8] - PR #144

### Fixed

- Fix `getOrCreateATAInstruction` to use `createAssociatedTokenAccountIdempotentInstruction`

## @meteora-ag/dlmm [1.3.7] - PR #143

### Fixed

- Fix `swapQuote` end price

## @meteora-ag/dlmm [1.3.6] - PR #116

### Changed

- Refactored; remove `position(V1)` interaction from SDK
- Throw error in `removeLiquidity` function if position doesn't have any liquidity

### Fixed

- Removed unused rpc call in `swap`

### Added

- Function `getPosition` to retrieve a single position data

## @meteora-ag/dlmm [1.3.5] - PR #136

### Fixed

- Fixed the `getBins` method to handle the corner case when no bin arrays created for the requested bin ids.

## @meteora-ag/dlmm [1.3.4] - PR #127

### Changed

- Use estimated compute unit instead of 1.4m compute unit for instructions.

## @meteora-ag/dlmm [1.3.3] - PR #133

### Changed

- Update parameters for `ts-client` function `seedLiquiditySingleBin`

## @meteora-ag/dlmm [1.3.2] - PR #134

### Changed

- Close wrap SOL ATA when SOL is swap in direction.

## lb_clmm [0.8.2] - PR #115

### Added

- Add a new endpoint `initialize_customizable_permissionless_lb_pair`, that allows pool creator to be able to create pool with input `active_id`, `bin_step`, `base_factor`, `activation_point` and `alpha-vault`

### Changed

- Add a new PairType `CustomizablePermissionless`, that is set by using the new endpoint above.

- Remove `whitelisted_wallet` and `lock_duration` in pool state.

- Remove `subjected_to_bootstrap_liquidity_locking` in position state.

- With PairType as `Permission` and `CustomizablePermissionless`, `token_y_mint` is always quote token (SOL/USDC). Users are able to deposit both quote token and base token before `activation_slot`, but those pools doesn't allow user to deposit quote token in active_bin before `activation_slot`. After `activation_slot`, that are free for everyone.

- `PairType::Permission` allows user to withdraw base token before `activation_slot`, but `PairType::CustomizablePermissionless` doesn't allow user to withdraw base token before `activation_slot`

- Refactoring on file structures

### Removed

- Remove endpoint `set_lock_release_point`
- Remove endpoint `update_whitelisted_address`

### Breaking Changes

- Endpoint `initialize_position_by_operator` requires a new field `lock_release_point`, to allow position liquidity locking for compatibility with old launch mechanism in permissioned lb pair

## @meteora-ag/dlmm [1.3.0] - PR #115

### Added

- Add `createCustomizablePermissionlessLbPair` to allow user to create launch pool with more flexible configuration.

### Removed

- Remove `updateWhitelistedWallet`

### Breaking Changes

- `createPermissionLbPair` removed `lockDuration`
- `initializePositionByOperator` added `lockReleasePoint`
- `seedLiquidity` removed `operator` and `feeOwner`

## cli [0.4.0] - PR #115

### Added

- Add `initialize_customizable_permission_lb_pair`

### Removed

- Remove `update_whitelisted_wallet`

## @meteora-ag/dlmm [1.2.4] - PR #119

### Fixed

- Refactor `getBins` to work with any bin ranges

## @meteora-ag/dlmm [1.2.3] - PR #112

### Fixed

- Fixed `addLiquidityByStrategy` incorrect array bin indices calculation

## @meteora-ag/dlmm [1.2.2] - PR #110

### Fixed

- Fixed `quoteCreatePosition` incorrect result if bin range too short

## @meteora-ag/dlmm [1.2.0] - PR #109

### Removed

- Removed `removeLiquiditySingleSide`

## @meteora-ag/dlmm [1.1.6] - PR #108

### Added

- new method `createEmptyPosition` allows to create an empty position with the corresponding bin arrays.

## @meteora-ag/dlmm [1.1.5] - PR #107

### Fixed

- fix `getPairPubkeyIfExists` return type

## @meteora-ag/dlmm [1.1.4] - PR #107

### Fixed

- `removeLiquiditySingleSide`. Add in unwrap sol in post instructions

## @meteora-ag/dlmm [1.1.2] - PR #104

### Fixed

- `isSwapDisabled` checked against wrong field

## @meteora-ag/dlmm [1.1.1] - PR #103

### Removed

- Removed `swapInitiator` parameter from `swapQuoteExactOut` and `swapQuote`.

### Added

- `isSwapDisabled` to check whether the pool allow swap

## @meteora-ag/dlmm [1.1.0] - PR #101

### Changed

- `swapQuoteExactOut` and `swapQuote` require an additional `swapInitiator` parameter. `swapInitiator` is the address of the user who will initiate the swap transaction.

## lb_clmm [0.8.0] - PR #96

### Added

- Pool supports 2 modes now defined by `activation_type`. If `activation_type == 0`, activation is calculated based on slot. If `activation_type == 1`, activation is calculated based on timestamp.

### Changed

- Pool state added a new field `activation_type`
- Rename `pool.activation_slot` to `pool.activation_point`
- Rename `pool.pre_activation_slot_duration` to `pool.pre_activation_duration`
- Rename `pool.lock_duration_in_slot` to `pool.lock_duration`
- Rename `position.lock_release_slot` to `position.lock_release_point`

### Breaking Changes

- The activation condition for all endpoints will by validated by slot or timestamp based on `activation_type` in pool state
- All program endpoints to modify permissioned pool will migrate parameters with post_fix `_slot` to `_point`
- Rename endpoint `set_activation_slot` to `set_activation_point`
- Rename endpoint `set_pre_activation_slot_duration` to `set_pre_activation_duration`
- Rename endpoint `set_lock_release_slot` to `set_lock_release_point`
- Endpoint `initialize_permission_lb_pair` requires a new field `activation_type` in input parameters

### Removed

- `update_fee_owner` endpoint is removed

## common [0.3.0] - PR #96

### Changed

- `quote_exact_out` and `quote_exact_in` throw error when pool is disabled, or not activated for swap yet.

### Breaking Changes

- `quote_exact_out` and `quote_exact_in` require a new field `current_slot` in input parameters

## cli [0.3.0] - PR #96

### Removed

- `update_fee_owner` command is removed

### Breaking Changes

- Rename command `set_activation_slot` to `set_activation_point`
- Rename command `set_pre_activation_slot_duration` to `set_pre_activation_duration`
- Command `initialize_permission_lb_pair` require new `activation_type` parameter

## @meteora-ag/dlmm [1.0.55] - PR #96

### Changed

- `swapQuoteExactOut` and `swapQuote` throw error when pool is disabled, or not activated for swap yet.

### Breaking Changes

- Renamed `setActivationSlot` to `setActivationPoint`
- `createPermissionLbPair` require new `ActivationType` parameter

## @mercurial-finance/dynamic-amm-sdk [1.0.54] - PR #99

### Fixed

- `getAmountOutWithdrawSingleSide`. Ensured the correct withdrawal amount is returned

## @meteora-ag/dlmm [1.0.53] - PR #98

### Added

- `removeLiquiditySingleSide`. Withdraw only 1 token in the pair for the position
- `getWithdrawSingleSideAmount`. Calculates the total single-sided withdrawable amount

## @meteora-ag/dlmm [1.0.52] - PR #90

### Added

- extra field (`endPrice`) in swapQuote

## @meteora-ag/dlmm [1.0.51] - PR #94

### Added

- `getBinArraysRequiredByPositionRange`. Retrieves the bin arrays required to initialize multiple positions in continuous range.
- `initializeBinArrays`. Initializes bin arrays for the given bin array indexes if it wasn't initialized.

## @meteora-ag/dlmm [1.0.50] - PR #91

### Changed

- Support partial fill in `swapQuote` function

## @meteora-ag/dlmm [1.0.49] - PR #88

### Improvement

- Improve the `claimAllRewards` method with a more distinct filtering for claiming non empty swap fees and lm rewards per each kind.
- Filter positions with non zero LM rewards in the `claimAllLMRewards` method.
- Filter positions with non zero swap fees in the `claimAllSwapFee` method.

## @meteora-ag/dlmm [1.0.48] - PR #87

### Improvement

- Exclude positions without any fees and/or rewards from reward claims in the `claimAllRewards` method.

## @meteora-ag/dlmm [1.0.46] - PR #84

### Added

- `swapQuoteExactOut` for swap quote of program endpoint `swap_exact_out`.
- `swapExactOut` to create transaction to swap using program endpoint `swap_exact_out`.
- `swapWithPriceImpact` to create transaction to swap using program endpoint `swap_with_price_impact`.

### Breaking

- Renamed `swapQuoteAtBin` function to `swapExactInQuoteAtBin`

## lb_clmm [0.7.0] - PR #84

### Added

- Program endpoint `swap_exact_out`. It will consume the in amount until the exact out amount reached.
- Program endpoint `swap_with_price_impact`. Similar to minimum amount out (slippage), but in price impact form.

## common [0.1.1] - PR #84

### Added

- `quote_exact_out` for swap quote of program endpoint `swap_exact_out`.

### Breaking

- Renamed return type of `swap_exact_in` function, `SwapQuote` to `SwapExactInQuote`

## @meteora-ag/dlmm [1.0.45] - PR #76

### Improvement

- improve `getAllLbPairPositionsByUser` on some promise to run in parallel

## @meteora-ag/dlmm [1.0.45] - PR #76

### Fixed

- fix `addLiquidityByStrategy` not working when active bin is not within the liquidity

## commons [0.1.0] - PR #80

### Added

- Swap exact in quote

## @meteora-ag/dlmm [1.0.44] - PR #81

### Added

- `getEmissionRate` should not return ended reward, which can be read from `rewardDurationEnd`

## @meteora-ag/dlmm [1.0.43] - PR #76

### Changed

- update static function to support param program id

## lb_clmm [0.6.1] - PR #79

### Added

- Staging program id

## @meteora-ag/dlmm [1.0.42] - PR #78

### Fixed

- `swapQuote` not working on pool with bitmap extension when in token is tokenX

## @meteora-ag/dlmm [1.0.41] - PR #77

### Fixed

- `swapQuote` not working on pool with bitmap extension

## @meteora-ag/dlmm [1.0.40] - PR #74

### Added

- `getMaxPriceInBinArrays` to get the max price of a bin that has liquidity

## lb_clmm [0.6.0] - PR #75

### Added

- Introduces `pre_activation_swap_address` and pre_activation_slot_duration
  `pre_activation_slot_duration` fields.

### Removed

- `swap_cap_amount` and `swap_cap_deactivate_slot` fields.

### Breaking

- Reduced whitelisted_wallet from the size of 2 to 1. This break the `update_whitelisted_wallet` endpoint.

## @meteora-ag/dlmm [1.0.38] - PR #71

### Added

- `getTokensMintFromPoolAddress` helper function to get tokenX mint & tokenY mint from lb pair address

## @meteora-ag/dlmm [1.0.37] - PR #68

### Added

- `initializePositionByOperator` function allow operator to initialize positio for other user

### Fixed

- `withdrawLiquidity` error when close position due to rent receiver must be position owner

## @meteora-ag/dlmm [1.0.36] - PR #68

### Added

- `getPairPubkeyIfExists` function to get the public key of existing pool address, if the pool doesn't exists return null

## @meteora-ag/dlmm [1.0.35] - PR #59

### Added

- Support liquidity seeding for launch pool (permission pair) based on https://ilm.jup.ag/

### Fixed

- `findSwappableMinMaxBinId` returned invalid min/max bin id under some edge case
- `derivePosition` using invalid seed

## lb_clmm [0.5.2] - PR #59

### Added

- Add deposit single sided with exact amount endpoint

## lb_clmm [0.5.1] - PR #49

### Features

- Support creation of permissionless pair with same binstep but a different fee tier.

### Deprecated

- `derive_lb_pair_pda` no longer in use. Use `derive_lb_pair_pda2` for new pair PDA.
- `derive_preset_parameter_pda` no longer in use. Use `derive_preset_parameter_pda2` for new pair PDA.

### Breaking

- Initialization of `LbPair` PDA require `base_factor` as the fourth seed now. This break `InitializeLbPair` account context.
- Initialization of `PresetParameter` PDA require `base_factor` as the third seed now. This break `InitializePresetParameter` account context.

## @meteora-ag/dlmm [1.0.34] - PR #49

### Features

- Support creation of permissionless pair with same binstep, different fee tier.

### Deprecated

- `deriveLbPair` no longer in use. Use `deriveLbPair2` for new pair PDA.
- `derivePresetParameter` no longer in use. Use `derivePresetParameter2` for new preset parameter PDA.

## @mercurial-finance/dynamic-amm-sdk [1.0.33] - PR #67

### Fixed

- Fix position liquidity withdraw to position owner, instead of customized fee owner

## @mercurial-finance/dynamic-amm-sdk [1.0.32] - PR #58

### Added

- A new function to sync outdated pool to nearest market price bin

## @mercurial-finance/dlmm-sdk [1.0.30] - PR #65

- Fix create permission lb pair browser compatibility

## @mercurial-finance/dlmm-sdk [1.0.29] - PR #59

## Fixed

- Fix position quotation calculation for bin array creation.

## @mercurial-finance/dlmm-sdk [1.0.27] - PR #57

### Fixed

- Fix position quotation calculation for position count.
