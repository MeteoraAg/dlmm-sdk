use anchor_lang::prelude::*;
use anchor_spl::{
    memo::Memo,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::dlmm::{
    self,
    accounts::{BinArray, LbPair},
    program::LbClmm,
    types::RemainingAccountsInfo,
};

#[derive(Accounts)]
pub struct WithdrawIneligibleReward<'info> {
    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(mut)]
    pub funder_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub funder: Signer<'info>,

    #[account(mut)]
    pub bin_array: AccountLoader<'info, BinArray>,

    pub token_program: Interface<'info, TokenInterface>,

    pub memo_program: Program<'info, Memo>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the transfer hook accounts of the reward mint.
pub fn withdraw_ineligible_reward<'info>(
    ctx: Context<'info, WithdrawIneligibleReward<'info>>,
    reward_index: u64,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::withdraw_ineligible_reward(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::WithdrawIneligibleReward {
                lb_pair: accounts.lb_pair.to_account_info(),
                reward_vault: accounts.reward_vault.to_account_info(),
                reward_mint: accounts.reward_mint.to_account_info(),
                funder_token_account: accounts.funder_token_account.to_account_info(),
                funder: accounts.funder.to_account_info(),
                bin_array: accounts.bin_array.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        reward_index,
        remaining_accounts_info,
    )
}
