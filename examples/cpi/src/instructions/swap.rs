use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm::{self, accounts::LbPair, program::LbClmm, types::RemainingAccountsInfo};

#[derive(Accounts)]
pub struct Swap<'info> {
    pub user: Signer<'info>,

    #[account(mut, token::authority = user)]
    pub user_token_in: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut, token::authority = user)]
    pub user_token_out: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    /// CHECK: DLMM checks that it belongs to the pool.
    #[account(mut)]
    pub bin_array_bitmap_extension: Option<UncheckedAccount<'info>>,

    /// CHECK: DLMM checks that it is the pool's reserve.
    #[account(mut)]
    pub reserve_x: UncheckedAccount<'info>,

    /// CHECK: DLMM checks that it is the pool's reserve.
    #[account(mut)]
    pub reserve_y: UncheckedAccount<'info>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,

    /// CHECK: DLMM checks that it is the pool's oracle.
    #[account(mut)]
    pub oracle: UncheckedAccount<'info>,

    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,

    /// CHECK: DLMM checks the address.
    pub memo_program: UncheckedAccount<'info>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,
    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn swap<'info>(
    ctx: Context<'info, Swap<'info>>,
    amount_in: u64,
    minimum_amount_out: u64,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<u64> {
    let accounts = ctx.accounts;
    let balance_before = accounts.user_token_out.amount;

    dlmm::cpi::swap2(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::Swap2 {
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
                host_fee_in: None,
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
        minimum_amount_out,
        remaining_accounts_info,
    )?;

    // The account still holds the balance from before the CPI.
    accounts.user_token_out.reload()?;
    Ok(accounts.user_token_out.amount - balance_before)
}
