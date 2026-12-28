use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm::{
    self,
    accounts::{BinArrayBitmapExtension, LbPair},
    program::LbClmm,
    types::{PlaceLimitOrderParams, RemainingAccountsInfo},
};

#[derive(Accounts)]
pub struct PlaceLimitOrder<'info> {
    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub bin_array_bitmap_extension: Option<AccountLoader<'info, BinArrayBitmapExtension>>,

    #[account(mut)]
    pub reserve: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(mut)]
    pub limit_order: Signer<'info>,

    #[account(mut)]
    pub payer: Signer<'info>,

    /// CHECK: Any address. DLMM records it as the order's owner, who alone can cancel and close it.
    pub owner: UncheckedAccount<'info>,

    #[account(mut)]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,

    pub sender: Signer<'info>,

    pub token_program: Interface<'info, TokenInterface>,

    pub system_program: Program<'info, System>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the transfer hook accounts of the deposited token, then the bin
/// arrays of the bins.
pub fn place_limit_order<'info>(
    ctx: Context<'info, PlaceLimitOrder<'info>>,
    params: PlaceLimitOrderParams,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::place_limit_order(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::PlaceLimitOrder {
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                reserve: accounts.reserve.to_account_info(),
                token_mint: accounts.token_mint.to_account_info(),
                limit_order: accounts.limit_order.to_account_info(),
                payer: accounts.payer.to_account_info(),
                owner: accounts.owner.to_account_info(),
                user_token: accounts.user_token.to_account_info(),
                sender: accounts.sender.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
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
