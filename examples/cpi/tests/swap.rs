mod common;

use anchor_lang::error::ErrorCode;
use common::*;
use cpi_example::dlmm::{self, error::LbClmmError};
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
    replace_account(&mut swap, dlmm::ID, cpi_example::ID);
    let failure = market.send(swap, &[&user]).unwrap_err();

    assert_custom_error(failure, ErrorCode::InvalidProgramId);
}
