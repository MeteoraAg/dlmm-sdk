use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::PositionV2, program::LbClmm};

#[derive(Accounts)]
pub struct ClosePosition2<'info> {
    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    pub sender: Signer<'info>,

    /// CHECK: Receives the rent. When the operator signs, DLMM requires the position's owner.
    #[account(mut)]
    pub rent_receiver: UncheckedAccount<'info>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn close_position2(ctx: Context<ClosePosition2>) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::close_position2(CpiContext::new(
        accounts.dlmm_program.key(),
        dlmm::cpi::accounts::ClosePosition2 {
            position: accounts.position.to_account_info(),
            sender: accounts.sender.to_account_info(),
            rent_receiver: accounts.rent_receiver.to_account_info(),
            event_authority: accounts.dlmm_event_authority.to_account_info(),
            program: accounts.dlmm_program.to_account_info(),
        },
    ))
}
