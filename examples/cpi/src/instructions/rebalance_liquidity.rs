use anchor_lang::prelude::*;
use anchor_spl::{
    memo::Memo,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::dlmm::{
    self,
    accounts::{BinArrayBitmapExtension, LbPair, PositionV2},
    program::LbClmm,
    types::{RebalanceLiquidityParams, RemainingAccountsInfo},
};

#[derive(Accounts)]
pub struct RebalanceLiquidity<'info> {
    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub bin_array_bitmap_extension: Option<AccountLoader<'info, BinArrayBitmapExtension>>,

    #[account(mut)]
    pub user_token_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub user_token_y: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,

    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,

    pub owner: Signer<'info>,

    #[account(mut)]
    pub rent_payer: Signer<'info>,

    pub token_x_program: Interface<'info, TokenInterface>,

    pub token_y_program: Interface<'info, TokenInterface>,

    pub memo_program: Program<'info, Memo>,

    pub system_program: Program<'info, System>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the transfer hook accounts of token X, of token Y and of the
/// rewards, then the bin arrays, and for reward claims the DLMM program and the reward
/// accounts.
pub fn rebalance_liquidity<'info>(
    ctx: Context<'info, RebalanceLiquidity<'info>>,
    params: RebalanceLiquidityParams,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::rebalance_liquidity(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::RebalanceLiquidity {
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token_x: accounts.user_token_x.to_account_info(),
                user_token_y: accounts.user_token_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                owner: accounts.owner.to_account_info(),
                rent_payer: accounts.rent_payer.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        params,
        remaining_accounts_info,
    )
}
