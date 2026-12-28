use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::LbPair, program::LbClmm};

#[derive(Accounts)]
pub struct InitializePositionPda<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    pub base: Signer<'info>,

    /// CHECK: DLMM creates the position at the address of the pool, the base, the lower bin ID and
    /// the width.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,

    pub lb_pair: AccountLoader<'info, LbPair>,

    pub owner: Signer<'info>,

    pub system_program: Program<'info, System>,

    pub rent: Sysvar<'info, Rent>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn initialize_position_pda(
    ctx: Context<InitializePositionPda>,
    lower_bin_id: i32,
    width: i32,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::initialize_position_pda(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::InitializePositionPda {
                payer: accounts.payer.to_account_info(),
                base: accounts.base.to_account_info(),
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                owner: accounts.owner.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                rent: accounts.rent.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        lower_bin_id,
        width,
    )
}
