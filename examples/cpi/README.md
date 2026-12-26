# DLMM CPI Example

An [Anchor](https://www.anchor-lang.com) program that calls DLMM. `declare_program!` generates the CPI code from [`idls/dlmm.json`](../../idls/dlmm.json), and the tests run against the DLMM binary in [`artifacts`](../../artifacts).

| Instruction | Calls | Signs the CPI |
| --- | --- | --- |
| [`swap`](./src/instructions/swap.rs) | `swap2` | The user |
| [`create_position`](./src/instructions/create_position.rs) | `initialize_position2` | The authority, who pays the rent, the new position and the treasury PDA |
| [`add_liquidity`](./src/instructions/manage_liquidity.rs) | `add_liquidity_by_strategy2` | The treasury PDA |
| [`claim_fee`](./src/instructions/manage_liquidity.rs) | `claim_fee2` | The treasury PDA |
| [`remove_liquidity`](./src/instructions/manage_liquidity.rs) | `remove_liquidity_by_range2` | The treasury PDA |
| [`close_position`](./src/instructions/close_position.rs) | `close_position2` | The treasury PDA |
| [`withdraw`](./src/instructions/withdraw.rs) | `transfer_checked` of the token program | The treasury PDA |

The treasury is a PDA of the authority's address. It owns the positions and two token accounts. To fund it, send tokens to those accounts. Fees and removed liquidity come back to them, and `withdraw` sends them to the authority. It sends no memo, so the authority's token account must not require one.

## Build and Test

You need Rust and the [Solana CLI](https://solana.com/docs/intro/installation).

```bash
cd examples/cpi
cargo build-sbf
cargo test
```

## Use It in Your Program

1. Copy the instructions you need, and `idls/dlmm.json` into an `idls` folder next to your `Cargo.toml`. In this example `declare_program!` finds the file in the root of the repository.
2. Set your own program ID in `declare_id!`.
3. Replace the authority check with the rule your program needs. Whoever passes it controls the positions and the tokens.

Keep these properties when you change the code:

- `Program<'info, LbClmm>` pins the program that receives the signatures.
- DLMM checks its pool accounts, but it pays to any token account the position owner passes. Your program has to check who owns the destination.
- DLMM lets a position's operator add liquidity, and any owner can name your PDA as operator. Check that the position belongs to your PDA before you deposit into it.
- The caller sets the limits. Quote off-chain with the SDK and pass them in. A limit calculated on-chain from the pool's current price moves with that price and protects nothing.
- `remove_liquidity_by_range2` and `claim_fee2` take no minimum amounts. The example compares the treasury's balances before and after the removal.
- Call `reload()` on a token account before you read its balance after a CPI.

## Plan the Call Off-Chain

- **Bin arrays** follow the other accounts as remaining accounts. A swap takes the arrays of its route, in the order of the quote. Adding, removing and claiming take the arrays that cover the position, in ascending order. They must exist, and anyone can create one with `initialize_bin_array`.
- **Transfer hooks:** put the hook accounts of token X and then of token Y before the bin arrays, and describe them in `RemainingAccountsInfo`. `withdraw` takes only the hook accounts of its mint.
- **Bitmap extension:** pass `bin_array_bitmap_extension` when the swap or position reaches bin arrays outside indexes -512 to 511. Otherwise leave it out.
- **Compute units:** the default limit of 200,000 is too low for some calls. In the tests, adding to a position of 69 bins takes more than 400,000 and removing from it more than 250,000, so request a higher limit.

## Limits of the Example

- `close_position` needs a position with no liquidity, fees or rewards left, so claim after the last removal.
- The example does not claim farm rewards. A position that has earned rewards cannot be closed until they are claimed, so add `claim_reward2` before you use a pool with a farm.
- `create_position` makes a position of at most 70 bins.

The [CPI guide](https://docs.meteora.ag/developer-guides/dlmm/rust-integration/cpi) covers the other instructions. This program is an example and has not been audited.
