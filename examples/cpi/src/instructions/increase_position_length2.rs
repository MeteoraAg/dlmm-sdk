use anchor_lang::prelude::*;

use crate::dlmm::{
    self,
    accounts::{LbPair, PositionV2},
    program::LbClmm,
};

#[derive(Accounts)]
pub struct IncreasePositionLength2<'info> {
    #[account(mut)]
    pub funder: Signer<'info>,

    pub lb_pair: AccountLoader<'info, LbPair>,

    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    pub owner: Signer<'info>,

    pub system_program: Program<'info, System>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn increase_position_length2(
    ctx: Context<IncreasePositionLength2>,
    minimum_upper_bin_id: i32,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::increase_position_length2(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::IncreasePositionLength2 {
                funder: accounts.funder.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                position: accounts.position.to_account_info(),
                owner: accounts.owner.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        minimum_upper_bin_id,
    )
}
