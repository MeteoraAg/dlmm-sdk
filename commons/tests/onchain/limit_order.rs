//! Swaps through limit orders, and the cancellation that follows.
use std::collections::HashMap;

use dlmm_commons::{
    anchor_lang::prelude::*,
    calculate_transfer_fee_excluded_amount, derive_bin_array_pda, derive_event_authority_pda,
    dlmm::{
        self,
        client::{accounts, args},
        types::CustomizableParams,
    },
    remaining_accounts_from_hooks, LimitOrderStatus, ParsedLimitOrder, TransferHookAccounts,
};
use solana_signer::Signer;

use crate::common::*;

fn market(env: &mut Env, mints: [MintKind; 2], collect_fee_mode: u8) -> Pubkey {
    let params = CustomizableParams {
        collect_fee_mode,
        ..pool_params()
    };
    env.create_pool(mints, params)
}

/// Parses the order, cancels it, and compares what arrives.
fn check_cancel(env: &mut Env, lb_pair: Pubkey, limit_order: Pubkey) -> ParsedLimitOrder {
    let pool = env.pool(&lb_pair);
    let data = env.data(&limit_order);
    let (_, orders) = dlmm::accounts::LimitOrder::split_data(&data).unwrap();
    let indexes = bin_array_indexes(orders.iter().map(|order| order.bin_id));
    let bin_arrays: HashMap<_, _> = env.bin_arrays(lb_pair, &indexes);
    let parsed =
        ParsedLimitOrder::parse(&data, &bin_arrays, pool.parameters.collect_fee_mode).unwrap();

    let owner = env.payer.pubkey();
    let owner_token_x = env.ata(&owner, &pool.token_x_mint);
    let owner_token_y = env.ata(&owner, &pool.token_y_mint);
    let before = [env.balance(&owner_token_x), env.balance(&owner_token_y)];
    let (remaining_accounts_info, mut remaining_accounts) =
        remaining_accounts_from_hooks(&TransferHookAccounts::default()).unwrap();
    remaining_accounts.extend(
        indexes
            .iter()
            .map(|&index| AccountMeta::new(derive_bin_array_pda(lb_pair, index.into()), false)),
    );
    let mut bins: Vec<_> = orders.iter().map(|order| order.bin_id).collect();
    bins.sort_unstable();
    env.call(
        accounts::CancelLimitOrder {
            lb_pair,
            bin_array_bitmap_extension: None,
            reserve_x: pool.reserve_x,
            reserve_y: pool.reserve_y,
            token_x_mint: pool.token_x_mint,
            token_y_mint: pool.token_y_mint,
            limit_order,
            owner_token_x,
            owner_token_y,
            owner,
            token_x_program: env.token_program(&pool.token_x_mint),
            token_y_program: env.token_program(&pool.token_y_mint),
            memo_program: anchor_spl::memo::ID,
            event_authority: derive_event_authority_pda(),
            program: dlmm::ID,
        },
        args::CancelLimitOrder {
            bins,
            remaining_accounts_info,
        },
        remaining_accounts,
        &[],
    );

    let received = |mint: &Pubkey, amount| {
        calculate_transfer_fee_excluded_amount(&env.data(mint), env.clock().epoch, amount)
            .unwrap()
            .amount
    };
    assert_eq!(
        [
            env.balance(&owner_token_x) - before[0],
            env.balance(&owner_token_y) - before[1],
        ],
        [
            received(&pool.token_x_mint, parsed.summary.withdrawable_x),
            received(&pool.token_y_mint, parsed.summary.withdrawable_y),
        ]
    );
    parsed
}

fn fills_orders(mints: [MintKind; 2], collect_fee_mode: u8) {
    let env = &mut Env::new();
    let lb_pair = market(env, mints, collect_fee_mode);
    // Liquidity in the active bin and beyond the orders, so every swap finds
    // some in either direction.
    env.add_position(lb_pair, -35, 70, [50 * TOKENS, 50 * TOKENS]);
    let asks = env.place_limit_order(
        lb_pair,
        true,
        &[(1, 40 * TOKENS), (2, 40 * TOKENS), (3, 40 * TOKENS)],
    );
    let bids = env.place_limit_order(
        lb_pair,
        false,
        &[(-3, 40 * TOKENS), (-2, 40 * TOKENS), (-1, 40 * TOKENS)],
    );
    env.warp(1);

    // Fills part of the orders in a bin, then more of what is left of them.
    for amount in [30 * TOKENS, 9 * TOKENS, 1_000, 25 * TOKENS] {
        env.check_swap(Swap::exact_in(lb_pair, false, amount));
        env.warp(5);
    }
    env.check_swap(Swap::exact_out(lb_pair, false, 13 * TOKENS).with_host_fee());
    let second = env.place_limit_order(lb_pair, true, &[(2, 15 * TOKENS), (4, 15 * TOKENS)]);
    env.check_swap(Swap::exact_in(lb_pair, false, 20 * TOKENS).with_host_fee());
    env.check_swap(Swap::exact_out(lb_pair, false, 7 * TOKENS));

    for amount in [60 * TOKENS, 35 * TOKENS, 1_001] {
        env.check_swap(Swap::exact_out(lb_pair, true, amount));
        env.check_swap(Swap::exact_in(lb_pair, true, amount / 3 + 1_000).with_host_fee());
        env.warp(40);
    }

    let asks = check_cancel(env, lb_pair, asks);
    let bids = check_cancel(env, lb_pair, bids);
    assert!(asks.summary.total_filled_x > 0);
    assert!(asks.summary.total_fee_x + asks.summary.total_fee_y > 0);
    assert!(bids.summary.total_filled_y > 0);
    check_cancel(env, lb_pair, second);
}

#[test]
fn fills_limit_orders_collecting_the_input() {
    fills_orders([MintKind::Token; 2], 0);
}

#[test]
fn fills_limit_orders_collecting_token_y() {
    fills_orders([MintKind::Token; 2], 1);
}

#[test]
fn fills_limit_orders_of_transfer_fee_mints() {
    fills_orders([MintKind::TransferFee; 2], 0);
    fills_orders([MintKind::TransferFee; 2], 1);
}

#[test]
fn reports_a_partially_filled_order() {
    let env = &mut Env::new();
    let lb_pair = market(env, [MintKind::Token; 2], 0);
    let order = env.place_limit_order(lb_pair, true, &[(1, 40 * TOKENS), (2, 40 * TOKENS)]);
    env.warp(1);
    env.check_swap(Swap::exact_in(lb_pair, false, 50 * TOKENS));

    let parsed = check_cancel(env, lb_pair, order);
    // The swap filled the whole first order, which the program still calls
    // partially filled until more of the bin is filled.
    assert_eq!(parsed.bins[0].status, LimitOrderStatus::PartialFilled);
    assert_eq!(parsed.bins[0].unfilled_amount, 0);
    assert_eq!(parsed.bins[1].status, LimitOrderStatus::PartialFilled);
    assert!(parsed.bins[1].fulfilled_amount > 0);
    assert!(parsed.bins[1].unfilled_amount > 0 && parsed.bins[1].fee_y > 0);
}
