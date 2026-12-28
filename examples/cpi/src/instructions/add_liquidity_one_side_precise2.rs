use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm::{
    self,
    accounts::{BinArrayBitmapExtension, LbPair, PositionV2},
    program::LbClmm,
    types::{AddLiquiditySingleSidePreciseParameter2, RemainingAccountsInfo},
};

#[derive(Accounts)]
pub struct AddLiquidityOneSidePrecise2<'info> {
    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub bin_array_bitmap_extension: Option<AccountLoader<'info, BinArrayBitmapExtension>>,

    #[account(mut)]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub reserve: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_mint: Box<InterfaceAccount<'info, Mint>>,

    pub sender: Signer<'info>,

    pub token_program: Interface<'info, TokenInterface>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the transfer hook accounts of the token, then the bin arrays of
/// the deposit.
pub fn add_liquidity_one_side_precise2<'info>(
    ctx: Context<'info, AddLiquidityOneSidePrecise2<'info>>,
    liquidity_parameter: AddLiquiditySingleSidePreciseParameter2,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::add_liquidity_one_side_precise2(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::AddLiquidityOneSidePrecise2 {
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token: accounts.user_token.to_account_info(),
                reserve: accounts.reserve.to_account_info(),
                token_mint: accounts.token_mint.to_account_info(),
                sender: accounts.sender.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        liquidity_parameter,
        remaining_accounts_info,
    )
}
