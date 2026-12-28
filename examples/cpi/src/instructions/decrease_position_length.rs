use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::PositionV2, program::LbClmm};

#[derive(Accounts)]
pub struct DecreasePositionLength<'info> {
    /// CHECK: Receives the rent. The owner who signs chooses it.
    #[account(mut)]
    pub rent_receiver: UncheckedAccount<'info>,

    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    pub owner: Signer<'info>,

    pub system_program: Program<'info, System>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn decrease_position_length(
    ctx: Context<DecreasePositionLength>,
    length_to_remove: u16,
    side: u8,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::decrease_position_length(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::DecreasePositionLength {
                rent_receiver: accounts.rent_receiver.to_account_info(),
                position: accounts.position.to_account_info(),
                owner: accounts.owner.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        length_to_remove,
        side,
    )
}
