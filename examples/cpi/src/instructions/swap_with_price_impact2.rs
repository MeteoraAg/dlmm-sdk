use anchor_lang::prelude::*;
use anchor_spl::{
    memo::Memo,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::dlmm::{
    self,
    accounts::{BinArrayBitmapExtension, LbPair, Oracle},
    program::LbClmm,
    types::RemainingAccountsInfo,
};

#[derive(Accounts)]
pub struct SwapWithPriceImpact2<'info> {
    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub bin_array_bitmap_extension: Option<AccountLoader<'info, BinArrayBitmapExtension>>,

    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub user_token_in: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub user_token_out: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,

    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(mut)]
    pub oracle: AccountLoader<'info, Oracle>,

    #[account(mut, dup)]
    pub host_fee_in: Option<Box<InterfaceAccount<'info, TokenAccount>>>,

    pub user: Signer<'info>,

    pub token_x_program: Interface<'info, TokenInterface>,

    pub token_y_program: Interface<'info, TokenInterface>,

    pub memo_program: Program<'info, Memo>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the transfer hook accounts of token X and then of token Y, then
/// the bin arrays of the route.
pub fn swap_with_price_impact2<'info>(
    ctx: Context<'info, SwapWithPriceImpact2<'info>>,
    amount_in: u64,
    active_id: Option<i32>,
    max_price_impact_bps: u16,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<u64> {
    let accounts = ctx.accounts;
    let balance_before = accounts.user_token_out.amount;

    dlmm::cpi::swap_with_price_impact2(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::SwapWithPriceImpact2 {
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                user_token_in: accounts.user_token_in.to_account_info(),
                user_token_out: accounts.user_token_out.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                oracle: accounts.oracle.to_account_info(),
                host_fee_in: accounts
                    .host_fee_in
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user: accounts.user.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        amount_in,
        active_id,
        max_price_impact_bps,
        remaining_accounts_info,
    )?;

    // The account still holds the balance from before the CPI.
    accounts.user_token_out.reload()?;
    Ok(accounts.user_token_out.amount - balance_before)
}
