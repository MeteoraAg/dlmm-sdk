use anchor_lang::prelude::*;

use crate::dlmm::{
    self,
    accounts::{BinArray, BinArrayBitmapExtension, LbPair},
    program::LbClmm,
};

#[derive(Accounts)]
pub struct GoToABin<'info> {
    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    pub bin_array_bitmap_extension: Option<AccountLoader<'info, BinArrayBitmapExtension>>,

    pub from_bin_array: Option<AccountLoader<'info, BinArray>>,

    pub to_bin_array: Option<AccountLoader<'info, BinArray>>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn go_to_a_bin(ctx: Context<GoToABin>, bin_id: i32) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::go_to_a_bin(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::GoToABin {
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                from_bin_array: accounts
                    .from_bin_array
                    .as_ref()
                    .map(|account| account.to_account_info()),
                to_bin_array: accounts
                    .to_bin_array
                    .as_ref()
                    .map(|account| account.to_account_info()),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        bin_id,
    )
}
