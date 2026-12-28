use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::LbPair, program::LbClmm};

#[derive(Accounts)]
pub struct InitializeBinArray<'info> {
    pub lb_pair: AccountLoader<'info, LbPair>,

    /// CHECK: DLMM checks the address, and creates the account if it does not exist.
    #[account(mut)]
    pub bin_array: UncheckedAccount<'info>,

    #[account(mut)]
    pub funder: Signer<'info>,

    pub system_program: Program<'info, System>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn initialize_bin_array(ctx: Context<InitializeBinArray>, index: i64) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::initialize_bin_array(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::InitializeBinArray {
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array: accounts.bin_array.to_account_info(),
                funder: accounts.funder.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
            },
        ),
        index,
    )
}
