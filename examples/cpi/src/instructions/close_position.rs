use anchor_lang::prelude::*;

use crate::{
    dlmm::{self, accounts::PositionV2, program::LbClmm},
    TREASURY_SEED,
};

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(seeds = [TREASURY_SEED, authority.key().as_ref()], bump)]
    pub treasury: SystemAccount<'info>,

    #[account(mut)]
    pub position: AccountLoader<'info, PositionV2>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,
    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    dlmm::cpi::close_position2(CpiContext::new_with_signer(
        accounts.dlmm_program.key(),
        dlmm::cpi::accounts::ClosePosition2 {
            position: accounts.position.to_account_info(),
            sender: accounts.treasury.to_account_info(),
            rent_receiver: accounts.authority.to_account_info(),
            event_authority: accounts.dlmm_event_authority.to_account_info(),
            program: accounts.dlmm_program.to_account_info(),
        },
        &[treasury_seeds],
    ))
}
