# DLMM CPI Example

An [Anchor](https://www.anchor-lang.com) program with one instruction for each DLMM instruction a user can call. Each has the same name and arguments as the instruction it calls, and the user's wallet signs. `declare_program!` generates the CPI code from [`src/idl/dlmm.json`](../../src/idl/dlmm.json), and the tests run against the DLMM binary in [`tests/fixtures`](../../tests/fixtures).

| Area | Instruction | What it does |
| --- | --- | --- |
| Pools | [`initialize_lb_pair2`](./src/instructions/initialize_lb_pair2.rs) | Creates a pool for two mints with the bin step and fees of a preset parameter. |
|  | [`initialize_customizable_permissionless_lb_pair2`](./src/instructions/initialize_customizable_permissionless_lb_pair2.rs) | Creates the pool of two mints with fees and activation that its creator chooses. |
|  | [`initialize_bin_array`](./src/instructions/initialize_bin_array.rs) | Creates the bin array of an index, which holds the liquidity of its bins. |
|  | [`initialize_bin_array_bitmap_extension`](./src/instructions/initialize_bin_array_bitmap_extension.rs) | Creates the account that tracks the bin arrays outside the pool's own bitmap. |
|  | [`increase_oracle_length`](./src/instructions/increase_oracle_length.rs) | Makes the pool's oracle hold more observations. The funder pays the rent. |
|  | [`go_to_a_bin`](./src/instructions/go_to_a_bin.rs) | Moves the price of a pool to another bin when there is no liquidity in between. |
|  | [`set_pair_status_permissionless`](./src/instructions/set_pair_status_permissionless.rs) | Enables or disables a pool, for the creator of a pool that allows it. |
| Swaps | [`swap2`](./src/instructions/swap2.rs) | Swaps an exact amount in and returns the amount received. |
|  | [`swap_exact_out2`](./src/instructions/swap_exact_out2.rs) | Swaps for an exact amount out and returns the amount received. |
|  | [`swap_with_price_impact2`](./src/instructions/swap_with_price_impact2.rs) | Swaps an exact amount in within a price impact limit and returns the amount received. |
| Positions | [`initialize_position2`](./src/instructions/initialize_position2.rs) | Creates an empty position at a new address. |
|  | [`initialize_position_pda`](./src/instructions/initialize_position_pda.rs) | Creates an empty position at an address derived from a base key. |
|  | [`initialize_position_by_operator`](./src/instructions/initialize_position_by_operator.rs) | Opens a position for another wallet before activation. Any wallet can be its operator. |
|  | [`increase_position_length`](./src/instructions/increase_position_length.rs) | Adds bins to one side of a position. |
|  | [`increase_position_length2`](./src/instructions/increase_position_length2.rs) | Extends a position upwards to at least the given bin. |
|  | [`decrease_position_length`](./src/instructions/decrease_position_length.rs) | Removes empty bins from one side of a position. |
|  | [`update_position_operator`](./src/instructions/update_position_operator.rs) | Lets a wallet the owner picks manage the position. It is not an operator of DLMM. |
|  | [`set_permissionless_operation_bits`](./src/instructions/set_permissionless_operation_bits.rs) | Chooses what anyone can do with the position, such as claiming its fees to the owner. |
|  | [`close_position2`](./src/instructions/close_position2.rs) | Closes an empty position and returns its rent. |
|  | [`close_position_if_empty`](./src/instructions/close_position_if_empty.rs) | Closes a position if it is empty, and does nothing otherwise. |
| Liquidity | [`add_liquidity2`](./src/instructions/add_liquidity2.rs) | Adds liquidity with a distribution of each token over the bins. |
|  | [`add_liquidity_by_strategy2`](./src/instructions/add_liquidity_by_strategy2.rs) | Adds liquidity in the shape of a strategy. |
|  | [`add_liquidity_by_weight2`](./src/instructions/add_liquidity_by_weight2.rs) | Adds liquidity by a weight per bin. |
|  | [`add_liquidity_one_side_precise2`](./src/instructions/add_liquidity_one_side_precise2.rs) | Adds one token with an exact amount per bin. |
|  | [`remove_liquidity2`](./src/instructions/remove_liquidity2.rs) | Removes a share of the liquidity of the bins listed. |
|  | [`remove_liquidity_by_range2`](./src/instructions/remove_liquidity_by_range2.rs) | Removes a share of the liquidity of every bin in a range. |
|  | [`rebalance_liquidity`](./src/instructions/rebalance_liquidity.rs) | Removes, claims and adds liquidity in one call, and resizes the position to fit. |
| Fees and rewards | [`update_fees_and_reward2`](./src/instructions/update_fees_and_reward2.rs) | Books the fees and rewards a position has earned so far. |
|  | [`claim_fee2`](./src/instructions/claim_fee2.rs) | Claims the position's swap fees. |
|  | [`claim_reward2`](./src/instructions/claim_reward2.rs) | Claims one reward of the position, on a pool that has rewards. |
|  | [`withdraw_ineligible_reward`](./src/instructions/withdraw_ineligible_reward.rs) | Returns to the funder the reward emitted while no liquidity was active. |
| Limit orders | [`place_limit_order`](./src/instructions/place_limit_order.rs) | Places a limit order over one or more bins. |
|  | [`cancel_limit_order`](./src/instructions/cancel_limit_order.rs) | Cancels bins of a limit order and returns what they hold, filled or not. |
|  | [`close_limit_order_if_empty`](./src/instructions/close_limit_order_if_empty.rs) | Closes a limit order with nothing left, and does nothing otherwise. |

Left out: the instructions of the admin and operators, older versions that have a newer one, and those that are deprecated or only repair old accounts. `set_activation_point`, `set_pre_activation_duration` and `set_pre_activation_swap_address` are left out too, because they only work on pools that an operator creates.

## Build and Test

You need Rust and the [Solana CLI](https://solana.com/docs/intro/installation) 4.1 or later. `--arch v3` builds for SBPF version 3, the only version that mainnet accepts for new programs.

```bash
cd examples/cpi
cargo build-sbf --arch v3
cargo test
```

## Use It in Your Program

1. Copy the instruction files you need, and `src/idl/dlmm.json` into an `idls` folder next to your `Cargo.toml`. In this example `idls/dlmm.json` is a link to that file.
2. Add [`declare_program!(dlmm);`](https://www.anchor-lang.com/docs/features/declare-program) and the dependencies of [`Cargo.toml`](./Cargo.toml), and set your own program ID in `declare_id!`.

Keep these properties when you change the code:

- `Program<'info, LbClmm>` pins the program that receives the signatures.
- The caller sets the limits. Quote off-chain with the SDK and pass them in. A limit calculated on-chain from the pool's current price moves with that price and protects nothing.
- `remove_liquidity_by_range2` and `claim_fee2` take no minimum amounts, so a program that needs one compares balances before and after.
- Call `reload()` on a token account before you read its balance after a CPI.
- When a PDA of your program signs, use `CpiContext::new_with_signer` with its seeds. DLMM pays to any token account the position owner passes, and a position's operator can add liquidity, so check who owns the token accounts and the position.

## Plan the Call Off-Chain

- **Bin arrays** follow the other accounts as remaining accounts. A swap takes the arrays of its route, in the order of the quote. Adding, removing and claiming take the arrays that cover their bins, in ascending order. They must exist, and anyone can create one with `initialize_bin_array`.
- **Transfer hooks:** put the hook accounts of token X and then of token Y before the bin arrays, and describe them in `RemainingAccountsInfo`. An instruction that moves one token takes only the accounts of that token.
- **Host fee:** a swap with `host_fee_in` pays the host fee in a transfer of its own. When the token of that fee has a transfer hook, pass its hook accounts once more and describe them as a `TransferHookReferral` slice. DLMM reads the hook accounts in the order of the slices.
- **Bitmap extension:** pass `bin_array_bitmap_extension` when the swap or position reaches bin arrays outside indexes -512 to 511. Otherwise leave it out.
- **Compute units:** the default limit of 200,000 is too low for some calls. In the tests, adding to a position of 69 bins takes more than 400,000 and removing from it more than 250,000, so request a higher limit.
- **Positions:** a new position holds at most 70 bins. `increase_position_length` extends it by up to 91 bins at a time, on the lower side with `side` 0 and on the upper side with 1. It closes only with no liquidity, fees or rewards left, so claim after the last removal.
- **Rewards:** liquidity mining is deprecated. `fund_reward` fails with `Deprecated`, so it is left out, and `claim_reward2` and `withdraw_ineligible_reward` are for pools that already have a reward.

The [CPI guide](https://docs.meteora.ag/developer-guides/dlmm/rust-integration/cpi) explains CPI into DLMM. This program is an example and has not been audited.
