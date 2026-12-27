use anchor_lang::prelude::*;
use anchor_spl::{
    memo::Memo,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::dlmm::{
    self,
    accounts::{BinArrayBitmapExtension, LbPair, LimitOrder},
    program::LbClmm,
    types::RemainingAccountsInfo,
};

#[derive(Accounts)]
pub struct CancelLimitOrder<'info> {
    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub bin_array_bitmap_extension: Option<AccountLoader<'info, BinArrayBitmapExtension>>,

    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,

    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(mut)]
    pub limit_order: AccountLoader<'info, LimitOrder>,

    /// CHECK: The token program checks it when DLMM sends to it. It is not read when none of this
    /// token comes back.
    #[account(mut)]
    pub owner_token_x: UncheckedAccount<'info>,

    /// CHECK: The token program checks it when DLMM sends to it. It is not read when none of this
    /// token comes back.
    #[account(mut)]
    pub owner_token_y: UncheckedAccount<'info>,

    pub owner: Signer<'info>,

    pub token_x_program: Interface<'info, TokenInterface>,

    pub token_y_program: Interface<'info, TokenInterface>,

    pub memo_program: Program<'info, Memo>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the transfer hook accounts of token X and then of token Y, then
/// the bin arrays of the bins.
pub fn cancel_limit_order<'info>(
    ctx: Context<'info, CancelLimitOrder<'info>>,
    bins: Vec<i32>,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::cancel_limit_order(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::CancelLimitOrder {
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                limit_order: accounts.limit_order.to_account_info(),
                owner_token_x: accounts.owner_token_x.to_account_info(),
                owner_token_y: accounts.owner_token_y.to_account_info(),
                owner: accounts.owner.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        bins,
        remaining_accounts_info,
    )
}
