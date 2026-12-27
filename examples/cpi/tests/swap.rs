mod common;

use anchor_lang::{error::ErrorCode, prelude::Pubkey};
use common::*;
use cpi_example::{
    dlmm::{self, error::LbClmmError},
    instruction,
};
use solana_signer::Signer;

#[test]
fn swaps_and_returns_the_amount_received() {
    swap_both_ways(&mut Market::new());
}

#[test]
fn swaps_a_mint_with_a_transfer_hook() {
    let mut market = Market::with_transfer_hook();
    let token_x = market.token_x;
    let transfers = market.hook_count(&token_x);

    swap_both_ways(&mut market);

    assert_eq!(market.hook_count(&token_x), transfers + 2);
}

fn swap_both_ways(market: &mut Market) {
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    for (input, output) in [(token_x, token_y), (token_y, token_x)] {
        let input_before = market.balance(&input, &user.pubkey());
        let output_before = market.balance(&output, &user.pubkey());

        let swap = market.swap(&user.pubkey(), (&input, &output), 10 * TOKENS, 9 * TOKENS);
        let metadata = market.send(swap, &[&user]).unwrap();

        let received = market.balance(&output, &user.pubkey()) - output_before;
        assert!(received >= 9 * TOKENS);
        assert_eq!(
            market.balance(&input, &user.pubkey()),
            input_before - 10 * TOKENS
        );
        assert_eq!(metadata.return_data.data, received.to_le_bytes());
    }
}

#[test]
fn swaps_for_an_exact_amount_out() {
    let mut market = Market::new();
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let (accounts, remaining_accounts_info, remaining_accounts) =
        market.swap_accounts(&user.pubkey(), (&token_x, &token_y));
    let swap = cpi(
        accounts,
        instruction::SwapExactOut2 {
            max_in_amount: 11 * TOKENS,
            out_amount: 10 * TOKENS,
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    let metadata = market.send(swap, &[&user]).unwrap();

    let [x, y] = market.balances(&user.pubkey());
    assert_eq!(y, 110 * TOKENS);
    assert!((89 * TOKENS..90 * TOKENS).contains(&x));
    assert_eq!(metadata.return_data.data, (10 * TOKENS).to_le_bytes());
}

#[test]
fn swaps_within_a_price_impact() {
    let mut market = Market::new();
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let (accounts, remaining_accounts_info, remaining_accounts) =
        market.swap_accounts(&user.pubkey(), (&token_x, &token_y));
    let swap = cpi(
        accounts,
        instruction::SwapWithPriceImpact2 {
            amount_in: 10 * TOKENS,
            active_id: Some(0),
            max_price_impact_bps: 500,
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    let metadata = market.send(swap, &[&user]).unwrap();

    let [x, y] = market.balances(&user.pubkey());
    assert_eq!(x, 90 * TOKENS);
    assert!(y > 109 * TOKENS);
    assert_eq!(metadata.return_data.data, (y - 100 * TOKENS).to_le_bytes());
}

#[test]
fn swap_fails_below_the_minimum_amount_out() {
    let mut market = Market::new();
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let swap = market.swap(
        &user.pubkey(),
        (&token_x, &token_y),
        10 * TOKENS,
        10 * TOKENS,
    );
    let failure = market.send(swap, &[&user]).unwrap_err();

    assert_custom_error(failure, LbClmmError::ExceededAmountSlippageTolerance);
}

#[test]
fn swap_rejects_another_program_in_place_of_dlmm() {
    let mut market = Market::new();
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let mut swap = market.swap(&user.pubkey(), (&token_x, &token_y), 10 * TOKENS, 0);
    replace_account(&mut swap, dlmm::ID, Pubkey::new_unique());
    let failure = market.send(swap, &[&user]).unwrap_err();

    assert_custom_error(failure, ErrorCode::InvalidProgramId);
}
