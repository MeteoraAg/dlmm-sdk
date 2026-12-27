use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm::{self, accounts::TokenBadge, program::LbClmm, types::CustomizableParams};

#[derive(Accounts)]
pub struct InitializeCustomizablePermissionlessLbPair2<'info> {
    /// CHECK: DLMM creates the pool at the address it derives from the two mints.
    #[account(mut)]
    pub lb_pair: UncheckedAccount<'info>,

    /// CHECK: DLMM creates it at the pool's bitmap extension address.
    #[account(mut)]
    pub bin_array_bitmap_extension: Option<UncheckedAccount<'info>>,

    pub token_mint_x: Box<InterfaceAccount<'info, Mint>>,

    pub token_mint_y: Box<InterfaceAccount<'info, Mint>>,

    /// CHECK: DLMM creates the reserve at the address of the pool and the mint.
    #[account(mut)]
    pub reserve_x: UncheckedAccount<'info>,

    /// CHECK: DLMM creates the reserve at the address of the pool and the mint.
    #[account(mut)]
    pub reserve_y: UncheckedAccount<'info>,

    /// CHECK: DLMM creates it at the pool's oracle address.
    #[account(mut)]
    pub oracle: UncheckedAccount<'info>,

    pub user_token_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub funder: Signer<'info>,

    pub token_badge_x: Option<AccountLoader<'info, TokenBadge>>,

    pub token_badge_y: Option<AccountLoader<'info, TokenBadge>>,

    pub token_program_x: Interface<'info, TokenInterface>,

    pub token_program_y: Interface<'info, TokenInterface>,

    pub system_program: Program<'info, System>,

    pub user_token_y: Box<InterfaceAccount<'info, TokenAccount>>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn initialize_customizable_permissionless_lb_pair2(
    ctx: Context<InitializeCustomizablePermissionlessLbPair2>,
    params: CustomizableParams,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::initialize_customizable_permissionless_lb_pair2(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::InitializeCustomizablePermissionlessLbPair2 {
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                token_mint_x: accounts.token_mint_x.to_account_info(),
                token_mint_y: accounts.token_mint_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                oracle: accounts.oracle.to_account_info(),
                user_token_x: accounts.user_token_x.to_account_info(),
                funder: accounts.funder.to_account_info(),
                token_badge_x: accounts
                    .token_badge_x
                    .as_ref()
                    .map(|account| account.to_account_info()),
                token_badge_y: accounts
                    .token_badge_y
                    .as_ref()
                    .map(|account| account.to_account_info()),
                token_program_x: accounts.token_program_x.to_account_info(),
                token_program_y: accounts.token_program_y.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                user_token_y: accounts.user_token_y.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        params,
    )
}
