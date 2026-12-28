use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::LbPair, program::LbClmm};

#[derive(Accounts)]
pub struct SetPairStatusPermissionless<'info> {
    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    pub signer: Signer<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn set_pair_status_permissionless(
    ctx: Context<SetPairStatusPermissionless>,
    status: u8,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::set_pair_status_permissionless(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::SetPairStatusPermissionless {
                lb_pair: accounts.lb_pair.to_account_info(),
                signer: accounts.signer.to_account_info(),
            },
        ),
        status,
    )
}
