use anchor_lang::prelude::*;
use anchor_spl::{
    memo::Memo,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::dlmm::{
    self,
    accounts::{LbPair, PositionV2},
    program::LbClmm,
    types::RemainingAccountsInfo,
};

#[derive(Accounts)]
pub struct ClaimFee2<'info> {
    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    pub sender: Signer<'info>,

    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub user_token_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub user_token_y: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,

    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,

    pub token_program_x: Interface<'info, TokenInterface>,

    pub token_program_y: Interface<'info, TokenInterface>,

    pub memo_program: Program<'info, Memo>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the transfer hook accounts of token X and then of token Y, then
/// the bin arrays of the range.
pub fn claim_fee2<'info>(
    ctx: Context<'info, ClaimFee2<'info>>,
    min_bin_id: i32,
    max_bin_id: i32,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::claim_fee2(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::ClaimFee2 {
                lb_pair: accounts.lb_pair.to_account_info(),
                position: accounts.position.to_account_info(),
                sender: accounts.sender.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                user_token_x: accounts.user_token_x.to_account_info(),
                user_token_y: accounts.user_token_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                token_program_x: accounts.token_program_x.to_account_info(),
                token_program_y: accounts.token_program_y.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        min_bin_id,
        max_bin_id,
        remaining_accounts_info,
    )
}
