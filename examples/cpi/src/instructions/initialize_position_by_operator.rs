use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenAccount;

use crate::dlmm::{self, accounts::LbPair, program::LbClmm};

#[derive(Accounts)]
pub struct InitializePositionByOperator<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    pub base: Signer<'info>,

    /// CHECK: DLMM creates the position at the address of the pool, the base, the lower bin ID and
    /// the width.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,

    pub lb_pair: AccountLoader<'info, LbPair>,

    /// CHECK: Any wallet. DLMM records it as the position's owner and checks that
    /// `owner_token_x` belongs to it.
    pub owner: UncheckedAccount<'info>,

    /// The wallet that opens the position and becomes its operator. It is not an operator of DLMM.
    pub operator: Signer<'info>,

    pub operator_token_x: Box<InterfaceAccount<'info, TokenAccount>>,

    pub owner_token_x: Box<InterfaceAccount<'info, TokenAccount>>,

    pub system_program: Program<'info, System>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,

    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn initialize_position_by_operator(
    ctx: Context<InitializePositionByOperator>,
    lower_bin_id: i32,
    width: i32,
    fee_owner: Pubkey,
    lock_release_point: u64,
) -> Result<()> {
    let accounts = ctx.accounts;
    dlmm::cpi::initialize_position_by_operator(
        CpiContext::new(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::InitializePositionByOperator {
                payer: accounts.payer.to_account_info(),
                base: accounts.base.to_account_info(),
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                owner: accounts.owner.to_account_info(),
                operator: accounts.operator.to_account_info(),
                operator_token_x: accounts.operator_token_x.to_account_info(),
                owner_token_x: accounts.owner_token_x.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
        ),
        lower_bin_id,
        width,
        fee_owner,
        lock_release_point,
    )
}
