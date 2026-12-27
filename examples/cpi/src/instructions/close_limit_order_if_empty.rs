use anchor_lang::prelude::*;

use crate::dlmm::{self, accounts::LimitOrder, program::LbClmm};

#[derive(Accounts)]
pub struct CloseLimitOrderIfEmpty<'info> {
    #[account(mut)]
    pub limit_order: AccountLoader<'info, LimitOrder>,

    pub owner: Signer<'info>,

    /// CHECK: Receives the rent. The owner who signs chooses it.
    #[account(mut)]
    pub rent_receiver: UncheckedAccount<'info>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn close_limit_order_if_empty(ctx: Context<CloseLimitOrderIfEmpty>) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::close_limit_order_if_empty(CpiContext::new(
        accounts.dlmm_program.key(),
        dlmm::cpi::accounts::CloseLimitOrderIfEmpty {
            limit_order: accounts.limit_order.to_account_info(),
            owner: accounts.owner.to_account_info(),
            rent_receiver: accounts.rent_receiver.to_account_info(),
            event_authority: accounts.dlmm_event_authority.to_account_info(),
            program: accounts.dlmm_program.to_account_info(),
        },
    ))
}
