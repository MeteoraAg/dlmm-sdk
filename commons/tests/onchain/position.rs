//! Position amounts, fees and rewards against claiming and withdrawing them.
use dlmm_commons::{
    anchor_lang::prelude::*,
    derive_event_authority_pda,
    dlmm::{
        self,
        accounts::{BinArray, PositionV2},
        client::{accounts, args},
        types::RemainingAccountsInfo,
    },
    DynamicPosition,
};
use solana_signer::Signer;

use crate::common::*;

/// Spans five bin arrays.
const LOWER_BIN_ID: i32 = -100;
const WIDTH: i32 = 201;

fn parse(env: &Env, position: Pubkey) -> DynamicPosition {
    let state: PositionV2 = env.read(&position);
    let pool = env.pool(&state.lb_pair);
    let indexes =
        BinArray::get_bin_array_indexes_coverage(state.lower_bin_id, state.upper_bin_id).unwrap();
    assert_eq!(
        state.get_bin_array_keys_coverage().unwrap().len(),
        indexes.len()
    );
    DynamicPosition::parse(
        &env.data(&position),
        &pool,
        &env.bin_arrays(state.lb_pair, &indexes),
        env.clock().unix_timestamp,
    )
    .unwrap()
}

/// A pool paying one reward token per second.
fn set_reward(env: &mut Env, lb_pair: Pubkey) -> Pubkey {
    let mint = env.create_mint(MintKind::Token);
    let vault = env.fund(&lb_pair, &mint, 1_000_000 * TOKENS);
    let now = env.clock().unix_timestamp as u64;

    let mut pool = env.pool(&lb_pair);
    pool.parameters.function_type = 1;
    let reward = &mut pool.reward_infos[0];
    reward.mint = mint;
    reward.vault = vault;
    reward.reward_duration = 100_000;
    reward.reward_duration_end = now + 100_000;
    reward.reward_rate = u128::from(TOKENS) << 64;
    reward.last_update_time = now;
    env.write(&lb_pair, &pool);
    mint
}

#[test]
fn matches_claims_and_withdrawal() {
    let env = &mut Env::new();
    let lb_pair = env.create_pool([MintKind::Token; 2], pool_params());
    let position = env.add_position(
        lb_pair,
        LOWER_BIN_ID,
        WIDTH,
        [10_000 * TOKENS, 10_000 * TOKENS],
    );
    env.add_position(lb_pair, -35, 70, [3_000 * TOKENS, 3_000 * TOKENS]);
    let reward_mint = set_reward(env, lb_pair);
    for (swap_for_y, amount) in [(true, 9_000), (false, 16_000), (true, 2_000)] {
        env.warp(60);
        env.check_swap(Swap::exact_in(lb_pair, swap_for_y, amount * TOKENS));
    }
    env.warp(120);

    let parsed = parse(env, position);
    assert!(parsed.fee_x > 0 && parsed.fee_y > 0 && parsed.rewards[0] > 0);
    assert!(!parsed.is_empty());

    let pool = env.pool(&lb_pair);
    let owner = env.payer.pubkey();
    let user_token_x = env.ata(&owner, &pool.token_x_mint);
    let user_token_y = env.ata(&owner, &pool.token_y_mint);
    let user_reward = env.fund(&owner, &reward_mint, 0);
    let bin_arrays = BinArray::get_bin_array_account_metas_coverage(
        LOWER_BIN_ID,
        LOWER_BIN_ID + WIDTH - 1,
        lb_pair,
    )
    .unwrap();
    let token_program = env.token_program(&pool.token_x_mint);
    let no_hooks = || RemainingAccountsInfo { slices: vec![] };
    let balances = |env: &Env| [env.balance(&user_token_x), env.balance(&user_token_y)];

    env.call(
        accounts::ClaimReward2 {
            lb_pair,
            position,
            sender: owner,
            reward_vault: pool.reward_infos[0].vault,
            reward_mint,
            user_token_account: user_reward,
            token_program,
            memo_program: anchor_spl::memo::ID,
            event_authority: derive_event_authority_pda(),
            program: dlmm::ID,
        },
        args::ClaimReward2 {
            reward_index: 0,
            min_bin_id: LOWER_BIN_ID,
            max_bin_id: LOWER_BIN_ID + WIDTH - 1,
            remaining_accounts_info: no_hooks(),
        },
        bin_arrays.clone(),
        &[],
    );
    assert_eq!(env.balance(&user_reward), parsed.rewards[0]);

    let before = balances(env);
    env.call(
        accounts::ClaimFee2 {
            lb_pair,
            position,
            sender: owner,
            reserve_x: pool.reserve_x,
            reserve_y: pool.reserve_y,
            user_token_x,
            user_token_y,
            token_x_mint: pool.token_x_mint,
            token_y_mint: pool.token_y_mint,
            token_program_x: token_program,
            token_program_y: token_program,
            memo_program: anchor_spl::memo::ID,
            event_authority: derive_event_authority_pda(),
            program: dlmm::ID,
        },
        args::ClaimFee2 {
            min_bin_id: LOWER_BIN_ID,
            max_bin_id: LOWER_BIN_ID + WIDTH - 1,
            remaining_accounts_info: no_hooks(),
        },
        bin_arrays.clone(),
        &[],
    );
    let after = balances(env);
    assert_eq!(
        [after[0] - before[0], after[1] - before[1]],
        [parsed.fee_x, parsed.fee_y]
    );

    env.call(
        accounts::RemoveLiquidityByRange2 {
            position,
            lb_pair,
            bin_array_bitmap_extension: None,
            user_token_x,
            user_token_y,
            reserve_x: pool.reserve_x,
            reserve_y: pool.reserve_y,
            token_x_mint: pool.token_x_mint,
            token_y_mint: pool.token_y_mint,
            sender: owner,
            token_x_program: token_program,
            token_y_program: token_program,
            memo_program: anchor_spl::memo::ID,
            event_authority: derive_event_authority_pda(),
            program: dlmm::ID,
        },
        args::RemoveLiquidityByRange2 {
            from_bin_id: LOWER_BIN_ID,
            to_bin_id: LOWER_BIN_ID + WIDTH - 1,
            bps_to_remove: 10_000,
            remaining_accounts_info: no_hooks(),
        },
        bin_arrays,
        &[],
    );
    let removed = balances(env);
    assert_eq!(
        [removed[0] - after[0], removed[1] - after[1]],
        [parsed.amount_x, parsed.amount_y]
    );
    assert!(parse(env, position).is_empty());
}
