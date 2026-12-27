mod common;

use anchor_lang::prelude::*;
use common::*;
use cpi_example::{
    accounts,
    dlmm::{
        self,
        types::{
            AccountsType, BinLimitOrderAmount, PlaceLimitOrderParams, RemainingAccountsInfo,
            RemainingAccountsSlice,
        },
    },
    instruction,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn places_cancels_and_closes_a_limit_order() {
    trade_a_limit_order(&mut Market::new());
}

#[test]
fn trades_a_limit_order_with_a_transfer_hook_mint() {
    let mut market = Market::with_transfer_hook();
    let token_x = market.token_x;
    let transfers = market.hook_count(&token_x);

    trade_a_limit_order(&mut market);

    // The order, the swap and the cancellation each move token X once.
    assert_eq!(market.hook_count(&token_x), transfers + 3);
}

/// Sells token X in three bins above the price, lets a swap fill part of it, and takes the rest.
fn trade_a_limit_order(market: &mut Market) {
    let user = market.funded_wallet(100 * TOKENS);
    let limit_order = Keypair::new();
    let (token_x, token_y) = (market.token_x, market.token_y);
    let bin_array = AccountMeta::new(market.bin_array(0), false);

    let hook_accounts = token_x.hook_accounts();
    let slices = if hook_accounts.is_empty() {
        Vec::new()
    } else {
        vec![RemainingAccountsSlice {
            accounts_type: AccountsType::TransferHookX,
            length: hook_accounts.len() as u8,
        }]
    };
    let mut remaining_accounts = hook_accounts;
    remaining_accounts.push(bin_array.clone());
    let place = cpi(
        accounts::PlaceLimitOrder {
            lb_pair: market.lb_pair,
            bin_array_bitmap_extension: None,
            reserve: token_x.reserve,
            token_mint: token_x.mint,
            limit_order: limit_order.pubkey(),
            payer: user.pubkey(),
            owner: user.pubkey(),
            user_token: token_x.account(&user.pubkey()),
            sender: user.pubkey(),
            token_program: token_x.program,
            system_program: System::id(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::PlaceLimitOrder {
            params: PlaceLimitOrderParams {
                is_ask_side: true,
                padding: [0; 16],
                relative_bin: None,
                bins: [1, 2, 3]
                    .map(|id| BinLimitOrderAmount {
                        id,
                        amount: 10 * TOKENS,
                    })
                    .to_vec(),
            },
            remaining_accounts_info: RemainingAccountsInfo { slices },
        },
        remaining_accounts,
    );
    market.send(place, &[&user, &limit_order]).unwrap();
    assert_eq!(market.balances(&user.pubkey()), [70 * TOKENS, 100 * TOKENS]);

    // An order with tokens stays open.
    let close = cpi(
        accounts::CloseLimitOrderIfEmpty {
            limit_order: limit_order.pubkey(),
            owner: user.pubkey(),
            rent_receiver: user.pubkey(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::CloseLimitOrderIfEmpty {},
        Vec::new(),
    );
    market.send(close.clone(), &[&user]).unwrap();
    assert!(market.exists(&limit_order.pubkey()));

    let trader = market.funded_wallet(100 * TOKENS);
    let swap = market.swap(&trader.pubkey(), (&token_y, &token_x), 100 * TOKENS, 0);
    market.send(swap, &[&trader]).unwrap();

    let (remaining_accounts_info, mut remaining_accounts) = market.transfer_hook_accounts();
    remaining_accounts.push(bin_array);
    let cancel = cpi(
        accounts::CancelLimitOrder {
            lb_pair: market.lb_pair,
            bin_array_bitmap_extension: None,
            reserve_x: token_x.reserve,
            reserve_y: token_y.reserve,
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            limit_order: limit_order.pubkey(),
            owner_token_x: token_x.account(&user.pubkey()),
            owner_token_y: token_y.account(&user.pubkey()),
            owner: user.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: anchor_spl::memo::ID,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::CancelLimitOrder {
            bins: vec![1, 2, 3],
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    market.send(cancel, &[&user]).unwrap();
    let [x, y] = market.balances(&user.pubkey());
    assert!(x > 70 * TOKENS && x < 100 * TOKENS);
    assert!(y > 100 * TOKENS);

    market.svm.expire_blockhash();
    market.send(close, &[&user]).unwrap();
    assert!(!market.exists(&limit_order.pubkey()));
}
