use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::Oracle, program::LbClmm};

#[derive(Accounts)]
pub struct IncreaseOracleLength<'info> {
    #[account(mut)]
    pub oracle: AccountLoader<'info, Oracle>,

    #[account(mut)]
    pub funder: Signer<'info>,

    pub system_program: Program<'info, System>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn increase_oracle_length(
    ctx: Context<IncreaseOracleLength>,
    length_to_add: u64,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::increase_oracle_length(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::IncreaseOracleLength {
                oracle: accounts.oracle.to_account_info(),
                funder: accounts.funder.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        length_to_add,
    )
}
