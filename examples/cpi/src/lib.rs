use anchor_lang::prelude::*;

pub mod instructions;

use instructions::*;

declare_id!("CpiExampLe111111111111111111111111111111111");

declare_program!(dlmm);

use dlmm::types::{LiquidityParameterByStrategy, RemainingAccountsInfo};

/// The treasury is a PDA of this seed and its authority's address. It owns the positions and the
/// tokens in its token accounts, and only its authority can use it.
#[constant]
pub const TREASURY_SEED: &[u8] = b"treasury";

#[error_code]
pub enum CpiExampleError {
    #[msg("The treasury does not own the position")]
    PositionNotOwnedByTreasury,
    #[msg("Removed less than the minimum amount")]
    RemovedAmountBelowMinimum,
}

#[program]
pub mod cpi_example {
    use super::*;

    /// Swaps an exact amount from the user's wallet and returns what the user received.
    pub fn swap<'info>(
        ctx: Context<'info, Swap<'info>>,
        amount_in: u64,
        minimum_amount_out: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<u64> {
        instructions::swap(ctx, amount_in, minimum_amount_out, remaining_accounts_info)
    }

    /// Creates an empty position of `width` bins for the treasury.
    pub fn create_position(
        ctx: Context<CreatePosition>,
        lower_bin_id: i32,
        width: i32,
    ) -> Result<()> {
        instructions::create_position(ctx, lower_bin_id, width)
    }

    /// Adds liquidity to the position with the treasury's tokens.
    pub fn add_liquidity<'info>(
        ctx: Context<'info, ManageLiquidity<'info>>,
        liquidity_parameter: LiquidityParameterByStrategy,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity(ctx, liquidity_parameter, remaining_accounts_info)
    }

    /// Claims the position's swap fees into the treasury.
    pub fn claim_fee<'info>(
        ctx: Context<'info, ManageLiquidity<'info>>,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::claim_fee(ctx, remaining_accounts_info)
    }

    /// Removes a share of the liquidity in every bin of the position into the treasury.
    pub fn remove_liquidity<'info>(
        ctx: Context<'info, ManageLiquidity<'info>>,
        bps_to_remove: u16,
        minimum_amount_x: u64,
        minimum_amount_y: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::remove_liquidity(
            ctx,
            bps_to_remove,
            minimum_amount_x,
            minimum_amount_y,
            remaining_accounts_info,
        )
    }

    /// Closes the empty position and returns its rent to the authority.
    pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
        instructions::close_position(ctx)
    }

    /// Sends the treasury's tokens to the authority.
    pub fn withdraw<'info>(ctx: Context<'info, Withdraw<'info>>, amount: u64) -> Result<()> {
        instructions::withdraw(ctx, amount)
    }
}
