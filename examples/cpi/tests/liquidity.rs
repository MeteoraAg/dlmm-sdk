mod common;

use anchor_lang::prelude::*;
use common::*;
use cpi_example::{
    accounts,
    dlmm::{
        self,
        accounts::PositionV2,
        types::{
            AccountsType, AddLiquidityParams, AddLiquiditySingleSidePreciseParameter2,
            BinLiquidityDistribution, BinLiquidityDistributionByWeight, BinLiquidityReduction,
            CompressedBinDepositAmount, LiquidityParameter, LiquidityParameterByWeight,
            RebalanceLiquidityParams, RemainingAccountsInfo, RemainingAccountsSlice,
            RemoveLiquidityParams,
        },
    },
    instruction,
};
use solana_signer::Signer;

#[test]
fn manages_a_position_from_creation_to_close() {
    manage_a_position(&mut Market::new());
}

#[test]
fn manages_a_position_with_a_transfer_hook_mint() {
    let mut market = Market::with_transfer_hook();
    manage_a_position(&mut market);

    // The setup moves token X once. Then come the add, two swaps, the claim and two removals.
    let token_x = market.token_x;
    assert_eq!(market.hook_count(&token_x), 7);
}

/// Adds, claims, removes in two steps and closes.
fn manage_a_position(market: &mut Market) {
    let user = market.funded_wallet(1_000 * TOKENS);
    let position = market.open_position(&user, 900 * TOKENS);
    let added = market.balances(&user.pubkey());
    assert!(added
        .iter()
        .all(|amount| (100 * TOKENS..101 * TOKENS).contains(amount)));

    market.trade();
    let update = cpi(
        accounts::UpdateFeesAndReward2 {
            position,
            lb_pair: market.lb_pair,
            owner: user.pubkey(),
            dlmm_program: dlmm::ID,
        },
        instruction::UpdateFeesAndReward2 {
            min_bin_id: LOWER_BIN_ID,
            max_bin_id: LOWER_BIN_ID + WIDTH - 1,
        },
        [-1, 0]
            .map(|index| AccountMeta::new(market.bin_array(index), false))
            .to_vec(),
    );
    market.send(update, &[&user]).unwrap();
    let state: PositionV2 = market.read(&position);
    assert!(state.fee_infos.iter().any(|fee| fee.fee_x_pending > 0));
    assert!(state.fee_infos.iter().any(|fee| fee.fee_y_pending > 0));

    let (token_x, token_y) = (market.token_x, market.token_y);
    let (remaining_accounts_info, remaining_accounts) = market.liquidity_remaining_accounts();
    let claim = cpi(
        accounts::ClaimFee2 {
            lb_pair: market.lb_pair,
            position,
            sender: user.pubkey(),
            reserve_x: token_x.reserve,
            reserve_y: token_y.reserve,
            user_token_x: token_x.account(&user.pubkey()),
            user_token_y: token_y.account(&user.pubkey()),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            token_program_x: token_x.program,
            token_program_y: token_y.program,
            memo_program: anchor_spl::memo::ID,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::ClaimFee2 {
            min_bin_id: LOWER_BIN_ID,
            max_bin_id: LOWER_BIN_ID + WIDTH - 1,
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    market.send(claim, &[&user]).unwrap();
    let claimed = market.balances(&user.pubkey());
    assert!(claimed[0] > added[0] && claimed[1] > added[1]);

    // Half of the bins around the price, then everything.
    let share = market.share(&position, 0);
    let (remaining_accounts_info, remaining_accounts) = market.liquidity_remaining_accounts();
    let remove_bins = cpi(
        market.remove_liquidity_accounts(&user.pubkey(), &position),
        instruction::RemoveLiquidity2 {
            bin_liquidity_removal: (-10..=10)
                .map(|bin_id| BinLiquidityReduction {
                    bin_id,
                    bps_to_remove: 5_000,
                })
                .collect(),
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    market.send(remove_bins, &[&user]).unwrap();
    assert_eq!(market.share(&position, 0), share - share / 2);
    let partly_removed = market.balances(&user.pubkey());
    assert!(partly_removed[0] > claimed[0] && partly_removed[1] > claimed[1]);

    let remove_all = remove_all(market, &user.pubkey(), &position);
    market.send(remove_all, &[&user]).unwrap();
    let removed = market.balances(&user.pubkey());
    assert!(removed[0] >= claimed[0] + 890 * TOKENS && removed[1] >= claimed[1] + 890 * TOKENS);

    // The fees of the removed liquidity are claimed, so the position can close.
    let lamports = market.svm.get_balance(&user.pubkey()).unwrap();
    let close = market.close_position(&user.pubkey(), &position);
    market.send(close, &[&user]).unwrap();
    assert!(!market.exists(&position));
    assert!(market.svm.get_balance(&user.pubkey()).unwrap() > lamports);
}

fn remove_all(
    market: &Market,
    sender: &Pubkey,
    position: &Pubkey,
) -> anchor_lang::solana_program::instruction::Instruction {
    let (remaining_accounts_info, remaining_accounts) = market.liquidity_remaining_accounts();
    cpi(
        market.remove_liquidity_accounts(sender, position),
        instruction::RemoveLiquidityByRange2 {
            from_bin_id: LOWER_BIN_ID,
            to_bin_id: LOWER_BIN_ID + WIDTH - 1,
            bps_to_remove: 10_000,
            remaining_accounts_info,
        },
        remaining_accounts,
    )
}

#[test]
fn adds_liquidity_with_a_distribution_and_with_weights() {
    let mut market = Market::new();
    let user = market.funded_wallet(100 * TOKENS);
    let position = market.create_position(&user);

    // Token Y below the price and token X above it.
    let (remaining_accounts_info, remaining_accounts) = market.liquidity_remaining_accounts();
    let add = cpi(
        market.add_liquidity_accounts(&user.pubkey(), &position),
        instruction::AddLiquidity2 {
            liquidity_parameter: LiquidityParameter {
                amount_x: 10 * TOKENS,
                amount_y: 10 * TOKENS,
                bin_liquidity_dist: vec![
                    BinLiquidityDistribution {
                        bin_id: -1,
                        distribution_x: 0,
                        distribution_y: 10_000,
                    },
                    BinLiquidityDistribution {
                        bin_id: 1,
                        distribution_x: 10_000,
                        distribution_y: 0,
                    },
                ],
            },
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    market.send(add, &[&user]).unwrap();
    assert_eq!(market.balances(&user.pubkey()), [90 * TOKENS; 2]);
    let shares = [-1, 1].map(|bin_id| market.share(&position, bin_id));
    assert!(shares.iter().all(|share| *share > 0));

    let (remaining_accounts_info, remaining_accounts) = market.liquidity_remaining_accounts();
    let add = cpi(
        market.add_liquidity_accounts(&user.pubkey(), &position),
        instruction::AddLiquidityByWeight2 {
            liquidity_parameter: LiquidityParameterByWeight {
                amount_x: 10 * TOKENS,
                amount_y: 10 * TOKENS,
                active_id: 0,
                max_active_bin_slippage: 3,
                bin_liquidity_dist: [-1, 1]
                    .map(|bin_id| BinLiquidityDistributionByWeight { bin_id, weight: 1 })
                    .to_vec(),
            },
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    market.send(add, &[&user]).unwrap();
    let [x, y] = market.balances(&user.pubkey());
    assert!(x < 81 * TOKENS && y < 81 * TOKENS);
    for (bin_id, share) in [-1, 1].into_iter().zip(shares) {
        assert!(market.share(&position, bin_id) > share);
    }
}

#[test]
fn adds_one_token_with_an_exact_amount_per_bin() {
    let mut market = Market::with_transfer_hook();
    let user = market.funded_wallet(100 * TOKENS);
    let position = market.create_position(&user);
    let token_x = market.token_x;

    let hook_accounts = token_x.hook_accounts();
    let remaining_accounts_info = RemainingAccountsInfo {
        slices: vec![RemainingAccountsSlice {
            accounts_type: AccountsType::TransferHookX,
            length: hook_accounts.len() as u8,
        }],
    };
    let mut remaining_accounts = hook_accounts;
    remaining_accounts.push(AccountMeta::new(market.bin_array(0), false));
    let add = cpi(
        accounts::AddLiquidityOneSidePrecise2 {
            position,
            lb_pair: market.lb_pair,
            bin_array_bitmap_extension: None,
            user_token: token_x.account(&user.pubkey()),
            reserve: token_x.reserve,
            token_mint: token_x.mint,
            sender: user.pubkey(),
            token_program: token_x.program,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::AddLiquidityOneSidePrecise2 {
            liquidity_parameter: AddLiquiditySingleSidePreciseParameter2 {
                bins: [1, 2, 3]
                    .map(|bin_id| CompressedBinDepositAmount {
                        bin_id,
                        amount: 1_000,
                    })
                    .to_vec(),
                decompress_multiplier: 1_000,
                max_amount: 3 * TOKENS,
            },
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    market.send(add, &[&user]).unwrap();

    assert_eq!(market.balance(&token_x, &user.pubkey()), 97 * TOKENS);
    assert!([1, 2, 3]
        .iter()
        .all(|bin_id| market.share(&position, *bin_id) > 0));
}

#[test]
fn rebalances_a_position_around_the_price() {
    let mut market = Market::new();
    let user = market.funded_wallet(1_000 * TOKENS);
    let position = market.open_position(&user, 900 * TOKENS);
    let added = market.balances(&user.pubkey());

    // Remove everything, then put one token into each of the 10 bins on both sides of the price.
    let (token_x, token_y) = (market.token_x, market.token_y);
    let (remaining_accounts_info, remaining_accounts) = market.liquidity_remaining_accounts();
    let add = |min_delta_id, max_delta_id, x0, y0| AddLiquidityParams {
        min_delta_id,
        max_delta_id,
        x0,
        y0,
        delta_x: 0,
        delta_y: 0,
        bit_flag: 0,
        favor_x_in_active_id: false,
        padding: [0; 16],
    };
    let rebalance = cpi(
        accounts::RebalanceLiquidity {
            position,
            lb_pair: market.lb_pair,
            bin_array_bitmap_extension: None,
            user_token_x: token_x.account(&user.pubkey()),
            user_token_y: token_y.account(&user.pubkey()),
            reserve_x: token_x.reserve,
            reserve_y: token_y.reserve,
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            owner: user.pubkey(),
            rent_payer: user.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: anchor_spl::memo::ID,
            system_program: System::id(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::RebalanceLiquidity {
            params: RebalanceLiquidityParams {
                active_id: 0,
                max_active_bin_slippage: 3,
                should_claim_fee: true,
                should_claim_reward: false,
                min_withdraw_x_amount: 800 * TOKENS,
                max_deposit_x_amount: 0,
                min_withdraw_y_amount: 800 * TOKENS,
                max_deposit_y_amount: 0,
                shrink_mode: 0,
                padding: [0; 31],
                removes: vec![RemoveLiquidityParams {
                    min_bin_id: Some(LOWER_BIN_ID),
                    max_bin_id: Some(LOWER_BIN_ID + WIDTH - 1),
                    bps: 10_000,
                    padding: [0; 16],
                }],
                adds: vec![add(-10, -1, 0, TOKENS), add(1, 10, TOKENS, 0)],
            },
            remaining_accounts_info,
        },
        remaining_accounts,
    );
    market.send(rebalance, &[&user]).unwrap();

    let state: PositionV2 = market.read(&position);
    assert_eq!((state.lower_bin_id, state.upper_bin_id), (-10, 10));
    assert!(market.share(&position, -10) > 0 && market.share(&position, 10) > 0);
    let [x, y] = market.balances(&user.pubkey());
    assert!(x > added[0] + 880 * TOKENS && y > added[1] + 880 * TOKENS);
}
