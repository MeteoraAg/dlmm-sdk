use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::{
    dlmm::{
        self,
        accounts::{LbPair, PositionV2},
        program::LbClmm,
        types::{LiquidityParameterByStrategy, RemainingAccountsInfo},
    },
    CpiExampleError, TREASURY_SEED,
};

/// The accounts of `add_liquidity`, `claim_fee` and `remove_liquidity`.
#[derive(Accounts)]
pub struct ManageLiquidity<'info> {
    pub authority: Signer<'info>,

    #[account(seeds = [TREASURY_SEED, authority.key().as_ref()], bump)]
    pub treasury: SystemAccount<'info>,

    // DLMM pays fees and liquidity to any account the owner passes, so the owner is checked here.
    #[account(mut, token::authority = treasury)]
    pub treasury_token_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut, token::authority = treasury)]
    pub treasury_token_y: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub lb_pair: AccountLoader<'info, LbPair>,

    // DLMM also accepts a position's operator, and any owner can name the treasury as operator.
    // Without this check the treasury's tokens could go into someone else's position.
    #[account(
        mut,
        constraint = position.load()?.owner == treasury.key()
            @ CpiExampleError::PositionNotOwnedByTreasury,
    )]
    pub position: AccountLoader<'info, PositionV2>,

    /// CHECK: DLMM checks that it belongs to the pool.
    #[account(mut)]
    pub bin_array_bitmap_extension: Option<UncheckedAccount<'info>>,

    /// CHECK: DLMM checks that it is the pool's reserve.
    #[account(mut)]
    pub reserve_x: UncheckedAccount<'info>,

    /// CHECK: DLMM checks that it is the pool's reserve.
    #[account(mut)]
    pub reserve_y: UncheckedAccount<'info>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,

    /// CHECK: DLMM checks the address.
    pub memo_program: UncheckedAccount<'info>,

    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,
    pub dlmm_program: Program<'info, LbClmm>,
}

pub fn add_liquidity<'info>(
    ctx: Context<'info, ManageLiquidity<'info>>,
    liquidity_parameter: LiquidityParameterByStrategy,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    dlmm::cpi::add_liquidity_by_strategy2(
        CpiContext::new_with_signer(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::AddLiquidityByStrategy2 {
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token_x: accounts.treasury_token_x.to_account_info(),
                user_token_y: accounts.treasury_token_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                sender: accounts.treasury.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        liquidity_parameter,
        remaining_accounts_info,
    )
}

pub fn claim_fee<'info>(
    ctx: Context<'info, ManageLiquidity<'info>>,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];
    let (lower_bin_id, upper_bin_id) = bin_range(&accounts.position)?;

    dlmm::cpi::claim_fee2(
        CpiContext::new_with_signer(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::ClaimFee2 {
                lb_pair: accounts.lb_pair.to_account_info(),
                position: accounts.position.to_account_info(),
                sender: accounts.treasury.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                user_token_x: accounts.treasury_token_x.to_account_info(),
                user_token_y: accounts.treasury_token_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                token_program_x: accounts.token_x_program.to_account_info(),
                token_program_y: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        lower_bin_id,
        upper_bin_id,
        remaining_accounts_info,
    )
}

pub fn remove_liquidity<'info>(
    ctx: Context<'info, ManageLiquidity<'info>>,
    bps_to_remove: u16,
    minimum_amount_x: u64,
    minimum_amount_y: u64,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];
    let (lower_bin_id, upper_bin_id) = bin_range(&accounts.position)?;
    let balance_x_before = accounts.treasury_token_x.amount;
    let balance_y_before = accounts.treasury_token_y.amount;

    dlmm::cpi::remove_liquidity_by_range2(
        CpiContext::new_with_signer(
            accounts.dlmm_program.key(),
            dlmm::cpi::accounts::RemoveLiquidityByRange2 {
                position: accounts.position.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token_x: accounts.treasury_token_x.to_account_info(),
                user_token_y: accounts.treasury_token_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                sender: accounts.treasury.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_event_authority.to_account_info(),
                program: accounts.dlmm_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        lower_bin_id,
        upper_bin_id,
        bps_to_remove,
        remaining_accounts_info,
    )?;

    // DLMM takes no minimum amounts here, so they are checked against what arrived.
    accounts.treasury_token_x.reload()?;
    accounts.treasury_token_y.reload()?;
    require!(
        accounts.treasury_token_x.amount - balance_x_before >= minimum_amount_x
            && accounts.treasury_token_y.amount - balance_y_before >= minimum_amount_y,
        CpiExampleError::RemovedAmountBelowMinimum
    );
    Ok(())
}

fn bin_range(position: &AccountLoader<PositionV2>) -> Result<(i32, i32)> {
    let position = position.load()?;
    Ok((position.lower_bin_id, position.upper_bin_id))
}
