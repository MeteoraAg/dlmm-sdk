//! Quotes on pools made for one behaviour each.
use dlmm_commons::{
    anchor_lang::{error::ErrorCode, prelude::*},
    calculate_transfer_fee_included_amount, derive_bin_array_pda,
    dlmm::types::CustomizableParams,
    quote_exact_in, quote_exact_in_with_price_impact, LBError, QuoteExactInParams,
};
use solana_signer::Signer;

use crate::common::*;

/// Market making liquidity in bins -100 to 100.
fn pool(env: &mut Env, mints: [MintKind; 2], params: CustomizableParams) -> Pubkey {
    let lb_pair = env.create_pool(mints, params);
    env.add_position(lb_pair, -100, 201, [10_000 * TOKENS, 10_000 * TOKENS]);
    env.warp(1);
    lb_pair
}

/// Exact in and exact out, both ways, small and over many bins.
fn swap_both_ways(env: &mut Env, lb_pair: Pubkey) {
    for swap_for_y in [true, false] {
        for amount in [1_000, 7 * TOKENS, 2_000 * TOKENS] {
            env.check_swap(Swap::exact_in(lb_pair, swap_for_y, amount));
            env.check_swap(Swap::exact_out(lb_pair, swap_for_y, amount));
            env.check_swap(Swap::exact_in(lb_pair, swap_for_y, amount + 1).with_host_fee());
            env.check_swap(Swap::exact_out(lb_pair, swap_for_y, amount + 3).with_host_fee());
            // Within the filter period, within the decay period and past it.
            env.warp(match amount {
                1_000 => 1,
                _ if amount < 100 * TOKENS => 7,
                _ => 60,
            });
        }
    }
}

#[test]
fn quotes_both_collect_fee_modes() {
    for collect_fee_mode in [0, 1] {
        let env = &mut Env::new();
        let params = CustomizableParams {
            collect_fee_mode,
            ..pool_params()
        };
        let lb_pair = pool(env, [MintKind::Token; 2], params);
        swap_both_ways(env, lb_pair);
    }
}

#[test]
fn quotes_a_liquidity_mining_pair() {
    let env = &mut Env::new();
    let lb_pair = pool(env, [MintKind::Token; 2], pool_params());
    // New liquidity mining pairs can no longer be created, so write one.
    let mut state = env.pool(&lb_pair);
    state.parameters.function_type = 1;
    env.write(&lb_pair, &state);
    swap_both_ways(env, lb_pair);
}

#[test]
fn quotes_token_2022_transfer_fees() {
    for collect_fee_mode in [0, 1] {
        let env = &mut Env::new();
        let params = CustomizableParams {
            collect_fee_mode,
            ..pool_params()
        };
        let lb_pair = pool(env, [MintKind::TransferFee; 2], params);
        swap_both_ways(env, lb_pair);
    }
}

#[test]
fn quotes_a_single_unit_and_fails_without_output() {
    let env = &mut Env::new();
    let lb_pair = pool(env, [MintKind::Token; 2], pool_params());
    env.check_swap_error(
        Swap::exact_in(lb_pair, true, 1),
        LBError::InsufficientOutAmount,
    );
    env.check_swap_error(Swap::exact_in(lb_pair, true, 0), LBError::InvalidInput);
    env.check_swap_error(
        Swap::exact_in(lb_pair, false, 1_000_000 * TOKENS),
        LBError::BitmapExtensionAccountIsNotProvided,
    );
}

#[test]
fn jumps_to_far_liquidity_through_the_bitmap_extension() {
    for swap_for_y in [false, true] {
        let env = &mut Env::new();
        let params = CustomizableParams {
            bin_step: 1,
            ..pool_params()
        };
        let lb_pair = env.create_pool([MintKind::Token; 2], params);
        env.initialize_bitmap_extension(lb_pair);

        // Inside and beyond the pair's own bitmap of bin arrays -512 to 511.
        let (side, amounts) = if swap_for_y {
            (-1, [0, 100 * TOKENS])
        } else {
            (1, [100 * TOKENS, 0])
        };
        env.add_position(lb_pair, side * 2_000 - 35, 70, amounts);
        env.add_position(lb_pair, side * 40_000 - 35, 70, amounts);
        env.warp(1);

        let quote = env.check_swap(Swap::exact_in(lb_pair, swap_for_y, TOKENS));
        assert!(quote.end_bin_id.abs() > 1_900);
        // Takes what is left of the near bins and jumps into the extension.
        let quote = env.check_swap(Swap::exact_out(lb_pair, swap_for_y, 150 * TOKENS));
        assert!(quote.end_bin_id.abs() > 39_900);
        env.warp(20);
        // Back through everything, to the other side of where it started.
        env.check_swap(Swap::exact_in(lb_pair, !swap_for_y, TOKENS / 100));
        env.check_swap(Swap::exact_out(lb_pair, !swap_for_y, TOKENS));
    }
}

#[test]
fn quotes_the_price_impact_limit() {
    let env = &mut Env::new();
    let lb_pair = pool(env, [MintKind::Token; 2], pool_params());
    let pool = env.pool(&lb_pair);
    let clock = env.clock();
    let amount_in = 500 * TOKENS;
    let bin_arrays = env.bin_arrays(lb_pair, &[-2, -1, 0, 1]);
    let (input_mint_data, output_mint_data) =
        (env.data(&pool.token_x_mint), env.data(&pool.token_y_mint));
    let params = || QuoteExactInParams {
        pool_address: lb_pair,
        pool: &pool,
        bin_arrays: &bin_arrays,
        bitmap_extension: None,
        amount_in,
        swap_for_y: true,
        has_referral: false,
        swapper: None,
        clock: &clock,
        input_mint_data: &input_mint_data,
        output_mint_data: &output_mint_data,
    };
    let quote = quote_exact_in(params()).unwrap();

    // The tightest limit the quote accepts is the tightest the program accepts.
    let max_price_impact_bps = (0..10_000)
        .find(|&bps| quote_exact_in_with_price_impact(params(), None, bps).is_ok())
        .unwrap();
    assert!(max_price_impact_bps > 0);
    assert_eq!(
        error_code(
            quote_exact_in_with_price_impact(params(), None, max_price_impact_bps - 1).unwrap_err()
        ),
        u32::from(LBError::ExceededAmountSlippageTolerance)
    );

    for (bps, succeeds) in [
        (max_price_impact_bps - 1, false),
        (max_price_impact_bps, true),
    ] {
        let (mut instruction, _) =
            env.swap_instruction(Swap::exact_in(lb_pair, true, amount_in), 0);
        use dlmm_commons::{
            anchor_lang::InstructionData,
            dlmm::{client::args, types::RemainingAccountsInfo},
        };
        instruction.data = args::SwapWithPriceImpact2 {
            amount_in,
            active_id: None,
            max_price_impact_bps: bps,
            remaining_accounts_info: RemainingAccountsInfo { slices: vec![] },
        }
        .data();
        assert_eq!(env.send(instruction, &[]).is_ok(), succeeds, "{bps} bps");
    }
    assert_eq!(env.pool(&lb_pair).active_id, quote.end_bin_id);
}

#[test]
fn quotes_activation_like_the_program() {
    let env = &mut Env::new();
    let activation_point = env.clock().unix_timestamp as u64 + 100;
    let lb_pair = env.create_pool([MintKind::Token; 2], pool_params());
    env.add_position(lb_pair, -35, 70, [100 * TOKENS, 100 * TOKENS]);
    let mut pool = env.pool(&lb_pair);
    pool.activation_point = activation_point;
    env.write(&lb_pair, &pool);
    let swap = Swap::exact_in(lb_pair, true, TOKENS);
    env.check_swap_error(swap, LBError::PoolDisabled);

    // The pre-activation swap address trades early.
    let mut pool = env.pool(&lb_pair);
    pool.pre_activation_swap_address = env.payer.pubkey();
    pool.pre_activation_duration = 100;
    env.write(&lb_pair, &pool);
    env.check_swap(swap);
}

#[test]
fn fails_on_a_missing_bin_array_like_the_program() {
    let env = &mut Env::new();
    let lb_pair = pool(env, [MintKind::Token; 2], pool_params());
    let pool = env.pool(&lb_pair);
    let clock = env.clock();
    let mut bin_arrays = env.bin_arrays(lb_pair, &[-2, -1, 0, 1]);
    bin_arrays.remove(&derive_bin_array_pda(lb_pair, -1));
    let (input_mint_data, output_mint_data) =
        (env.data(&pool.token_x_mint), env.data(&pool.token_y_mint));

    let amount_in = calculate_transfer_fee_included_amount(&input_mint_data, 0, 9_000 * TOKENS)
        .unwrap()
        .amount;
    let error = quote_exact_in(QuoteExactInParams {
        pool_address: lb_pair,
        pool: &pool,
        bin_arrays: &bin_arrays,
        bitmap_extension: None,
        amount_in,
        swap_for_y: true,
        has_referral: false,
        swapper: None,
        clock: &clock,
        input_mint_data: &input_mint_data,
        output_mint_data: &output_mint_data,
    })
    .unwrap_err();
    assert_eq!(
        error_code(error),
        u32::from(ErrorCode::AccountNotEnoughKeys)
    );
}
