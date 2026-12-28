mod common;

use anchor_lang::{prelude::*, Discriminator};
use common::*;
use cpi_example::{
    accounts,
    dlmm::{self, accounts::LbPair, types::RemainingAccountsInfo},
    instruction,
};
use solana_signer::Signer;

#[test]
fn claims_a_reward() {
    let mut market = Market::new();
    let reward = set_reward(&mut market, 1_000 * TOKENS, Pubkey::default());
    let user = market.funded_wallet(100 * TOKENS);
    let position = market.open_position(&user, 50 * TOKENS);
    market.fund(&reward, &user.pubkey(), 0);

    let mut clock = market.svm.get_sysvar::<Clock>();
    clock.unix_timestamp += 100;
    market.svm.set_sysvar(&clock);

    let claim = cpi(
        accounts::ClaimReward2 {
            lb_pair: market.lb_pair,
            position,
            sender: user.pubkey(),
            reward_vault: reward.account(&market.lb_pair),
            reward_mint: reward.mint,
            user_token_account: reward.account(&user.pubkey()),
            token_program: reward.program,
            memo_program: anchor_spl::memo::ID,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::ClaimReward2 {
            reward_index: 0,
            min_bin_id: LOWER_BIN_ID,
            max_bin_id: LOWER_BIN_ID + WIDTH - 1,
            remaining_accounts_info: RemainingAccountsInfo { slices: Vec::new() },
        },
        [-1, 0]
            .map(|index| AccountMeta::new(market.bin_array(index), false))
            .to_vec(),
    );
    market.send(claim, &[&user]).unwrap();

    let claimed = market.balance(&reward, &user.pubkey());
    assert!(claimed > 0);
    assert_eq!(
        market.balance(&reward, &market.lb_pair),
        1_000 * TOKENS - claimed
    );
}

#[test]
fn the_funder_withdraws_the_reward_nobody_earned() {
    let mut market = Market::new();
    let funder = market.funded_wallet(0);
    let reward = set_reward(&mut market, 1_000 * TOKENS, funder.pubkey());
    market.fund(&reward, &funder.pubkey(), 0);

    // 100 seconds of the reward passed with no active liquidity.
    let mut pool = market.pool();
    pool.reward_infos[0].cumulative_seconds_with_empty_liquidity_reward = 100;
    write_pool(&mut market, &pool);
    let mut clock = market.svm.get_sysvar::<Clock>();
    clock.unix_timestamp += 1_000;
    market.svm.set_sysvar(&clock);

    let withdraw = cpi(
        accounts::WithdrawIneligibleReward {
            lb_pair: market.lb_pair,
            reward_vault: reward.account(&market.lb_pair),
            reward_mint: reward.mint,
            funder_token_account: reward.account(&funder.pubkey()),
            funder: funder.pubkey(),
            bin_array: market.bin_array(0),
            token_program: reward.program,
            memo_program: anchor_spl::memo::ID,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::WithdrawIneligibleReward {
            reward_index: 0,
            remaining_accounts_info: RemainingAccountsInfo { slices: Vec::new() },
        },
        Vec::new(),
    );
    market.send(withdraw, &[&funder]).unwrap();

    assert_eq!(market.balance(&reward, &funder.pubkey()), 100 * TOKENS);
    assert_eq!(market.balance(&reward, &market.lb_pair), 900 * TOKENS);
}

/// Turns the pool into one with a reward of one token per second. DLMM does not create new rewards,
/// so the test writes this one into the pool and funds its vault.
fn set_reward(market: &mut Market, amount: u64, funder: Pubkey) -> Token {
    let mint = market.create_mint(anchor_spl::token::ID);
    let reward = Token::new(&market.lb_pair, mint, anchor_spl::token::ID, false);
    let lb_pair = market.lb_pair;
    market.fund(&reward, &lb_pair, amount);

    let mut pool = market.pool();
    let now = market.svm.get_sysvar::<Clock>().unix_timestamp as u64;
    pool.parameters.function_type = 1; // Liquidity mining.
    let info = &mut pool.reward_infos[0];
    info.mint = mint;
    info.funder = funder;
    info.vault = reward.account(&lb_pair);
    info.reward_duration = 1_000;
    info.reward_duration_end = now + 1_000;
    info.reward_rate = u128::from(TOKENS) << 64;
    info.last_update_time = now;
    write_pool(market, &pool);
    reward
}

fn write_pool(market: &mut Market, pool: &LbPair) {
    market.set_dlmm_account(
        market.lb_pair,
        [LbPair::DISCRIMINATOR, bytemuck::bytes_of(pool)].concat(),
    );
}
