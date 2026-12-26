use anchor_lang::{
    prelude::*,
    solana_program::{instruction::AccountMeta, program::invoke_signed},
};
use anchor_spl::{
    token_2022::spl_token_2022::instruction::transfer_checked,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::TREASURY_SEED;

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub authority: Signer<'info>,

    #[account(seeds = [TREASURY_SEED, authority.key().as_ref()], bump)]
    pub treasury: SystemAccount<'info>,

    #[account(mut, token::mint = mint, token::authority = treasury)]
    pub treasury_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(mut, token::mint = mint, token::authority = authority)]
    pub authority_token_account: InterfaceAccount<'info, TokenAccount>,

    pub mint: InterfaceAccount<'info, Mint>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// The remaining accounts are those of the mint's transfer hook, if it has one.
pub fn withdraw<'info>(ctx: Context<'info, Withdraw<'info>>, amount: u64) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    // Anchor's `transfer_checked` does not forward the accounts of a transfer hook.
    let mut instruction = transfer_checked(
        accounts.token_program.key,
        &accounts.treasury_token_account.key(),
        &accounts.mint.key(),
        &accounts.authority_token_account.key(),
        accounts.treasury.key,
        &[],
        amount,
        accounts.mint.decimals,
    )?;
    let mut account_infos = vec![
        accounts.treasury_token_account.to_account_info(),
        accounts.mint.to_account_info(),
        accounts.authority_token_account.to_account_info(),
        accounts.treasury.to_account_info(),
    ];
    for account in ctx.remaining_accounts {
        instruction.accounts.push(AccountMeta {
            pubkey: *account.key,
            is_signer: false,
            is_writable: account.is_writable,
        });
        account_infos.push(account.clone());
    }

    invoke_signed(&instruction, &account_infos, &[treasury_seeds])?;
    Ok(())
}
