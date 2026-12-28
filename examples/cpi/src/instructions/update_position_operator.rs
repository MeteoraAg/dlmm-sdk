use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::PositionV2, program::LbClmm};

#[derive(Accounts)]
pub struct UpdatePositionOperator<'info> {
    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    pub owner: Signer<'info>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn update_position_operator(
    ctx: Context<UpdatePositionOperator>,
    operator: Pubkey,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::update_position_operator(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::UpdatePositionOperator {
                position: accounts.position.to_account_info(),
                owner: accounts.owner.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        operator,
    )
}
