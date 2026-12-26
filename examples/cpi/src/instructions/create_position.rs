use anchor_lang::prelude::*;

use crate::{
    dlmm::{self, accounts::LbPair, program::LbClmm},
    TREASURY_SEED,
};

#[derive(Accounts)]
pub struct CreatePosition<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(seeds = [TREASURY_SEED, authority.key().as_ref()], bump)]
    pub treasury: SystemAccount<'info>,

    pub lb_pair: AccountLoader<'info, LbPair>,

    /// A new keypair. DLMM creates the position at its address.
    #[account(mut)]
    pub position: Signer<'info>,

    pub system_program: Program<'info, System>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,
    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn create_position(ctx: Context<CreatePosition>, lower_bin_id: i32, width: i32) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    dlmm::cpi::initialize_position2(
        CpiContext::new_with_signer(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::InitializePosition2 {
                payer: accounts.authority.to_account_info(),
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                owner: accounts.treasury.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
            &[treasury_seeds],
        ),
        lower_bin_id,
        width,
    )
}
