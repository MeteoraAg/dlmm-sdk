use anchor_lang::prelude::*;

use crate::dlmm::{
    self,
    accounts::{LbPair, PositionV2},
    program::LbClmm,
};

#[derive(Accounts)]
pub struct UpdateFeesAndReward2<'info> {
    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    pub owner: Signer<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

/// The remaining accounts are the bin arrays of the range.
pub fn update_fees_and_reward2<'info>(
    ctx: Context<'info, UpdateFeesAndReward2<'info>>,
    min_bin_id: i32,
    max_bin_id: i32,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::update_fees_and_reward2(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::UpdateFeesAndReward2 {
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                owner: accounts.owner.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        min_bin_id,
        max_bin_id,
    )
}
