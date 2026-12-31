# dlmm-commons

Off-chain math, quotes, account state, and PDA helpers for the DLMM program. The crate is `publish = false`. Depend on it from git.

The `solana-v3` and `solana-v4` features select the Solana crates Anchor builds against, and `solana-v3` is the default. Anchor does not compile with both on, so a crate on Anchor's `solana-v4` feature depends on this one with `default-features = false, features = ["solana-v4"]`. The crate needs Anchor 1.2.1 or later.

`quote_exact_in` follows the on-chain `swap2` and `quote_exact_out` follows `swap_exact_out2`, trading and transfer fees included. `quote_exact_in_with_price_impact` adds the price limit of `swap_with_price_impact2`. DLMM has no partial fill mode: a swap that the pool cannot fill fails, and so does its quote. The quotes are snapshot calculations that write nothing back, so fetch the pool again before quoting another swap. `bin_arrays` must hold every bin array the swap crosses, keyed by address: `get_bin_array_pubkeys_for_swap` lists them. Pass `swapper` to honor the pre-activation swap address; `None` is conservative and does not bypass activation. The result has the amounts of the `Swap3Evt` event: compare `excluded_transfer_fee_amount_out` with a minimum output, and `included_transfer_fee_amount_in` with a maximum input.

`Bin::get_swap_result_exact_in` and `Bin::get_swap_result_exact_out` quote a single bin. They take the fee rate from the `LbPair` they are given and no transfer fees.

`DynamicPosition::parse` gives what a position holds and can claim, and `ParsedLimitOrder::parse` what a limit order has filled and what cancelling it pays. Both take the raw account data, and their amounts are before transfer fees. `get_extra_account_metas_for_transfer_hook` resolves the accounts of a mint with a transfer hook: give it the source, destination, authority and amount of the real transfer, and a function that reads an account.

`dlmm::client::{accounts, args}` from `declare_program!` give each instruction's accounts and arguments. There is no RPC client and no higher-level instruction builder.

Pinned to DLMM release 0.13.1. The LiteSVM tests load the binaries under `tests/fixtures/` at the repository root.
