//! Token-2022 transfer fees, which quotes account for, and transfer hook
//! accounts, which swaps and other transfers pass.
use std::{
    future::{ready, Future},
    pin::pin,
    task::{Context, Poll, Waker},
};

use anchor_lang::{
    prelude::*,
    solana_program::{instruction::AccountMeta, pubkey::Pubkey},
};
use anchor_spl::token_2022::spl_token_2022::{
    self,
    extension::{
        transfer_fee::{TransferFee, TransferFeeConfig, MAX_FEE_BASIS_POINTS},
        transfer_hook, BaseStateWithExtensions, StateWithExtensions,
    },
};
use spl_transfer_hook_interface::offchain::{
    add_extra_account_metas_for_execute, AccountDataResult, AccountFetchError,
};

use crate::LBError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferFeeIncludedAmount {
    pub amount: u64,
    pub transfer_fee: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferFeeExcludedAmount {
    pub amount: u64,
    pub transfer_fee: u64,
}

/// The transfer fee active at `epoch`, if the mint has one. `mint_data` is the
/// raw account data of an SPL Token or Token-2022 mint.
pub fn get_epoch_transfer_fee(mint_data: &[u8], epoch: u64) -> Result<Option<TransferFee>> {
    let mint = StateWithExtensions::<spl_token_2022::state::Mint>::unpack(mint_data)?;
    Ok(mint
        .get_extension::<TransferFeeConfig>()
        .ok()
        .map(|config| *config.get_epoch_fee(epoch)))
}

/// What arrives when `transfer_fee_included_amount` is sent.
pub fn calculate_transfer_fee_excluded_amount(
    mint_data: &[u8],
    epoch: u64,
    transfer_fee_included_amount: u64,
) -> Result<TransferFeeExcludedAmount> {
    let transfer_fee = match get_epoch_transfer_fee(mint_data, epoch)? {
        Some(fee) => fee
            .calculate_fee(transfer_fee_included_amount)
            .ok_or(LBError::MathOverflow)?,
        None => 0,
    };
    let amount = transfer_fee_included_amount
        .checked_sub(transfer_fee)
        .ok_or(LBError::MathOverflow)?;

    Ok(TransferFeeExcludedAmount {
        amount,
        transfer_fee,
    })
}

/// What has to be sent for `transfer_fee_excluded_amount` to arrive.
pub fn calculate_transfer_fee_included_amount(
    mint_data: &[u8],
    epoch: u64,
    transfer_fee_excluded_amount: u64,
) -> Result<TransferFeeIncludedAmount> {
    let fee = get_epoch_transfer_fee(mint_data, epoch)?;
    let Some(fee) = fee.filter(|_| transfer_fee_excluded_amount > 0) else {
        return Ok(TransferFeeIncludedAmount {
            amount: transfer_fee_excluded_amount,
            transfer_fee: 0,
        });
    };

    // The token program's inverse fee is 0 at a 100% rate.
    let transfer_fee = if u16::from(fee.transfer_fee_basis_points) == MAX_FEE_BASIS_POINTS {
        u64::from(fee.maximum_fee)
    } else {
        fee.calculate_inverse_fee(transfer_fee_excluded_amount)
            .ok_or(LBError::MathOverflow)?
    };
    let amount = transfer_fee_excluded_amount
        .checked_add(transfer_fee)
        .ok_or(LBError::MathOverflow)?;
    require!(
        fee.calculate_fee(amount) == Some(transfer_fee),
        LBError::MathOverflow
    );

    Ok(TransferFeeIncludedAmount {
        amount,
        transfer_fee,
    })
}

/// The transfer a hook's accounts are resolved for.
#[derive(Debug, Clone, Copy)]
pub struct TransferHookContext {
    pub source: Pubkey,
    pub destination: Pubkey,
    pub authority: Pubkey,
    pub amount: u64,
}

/// The accounts a transfer of `mint` needs for its transfer hook; empty without
/// one. `fetch_account_data` reads an account, and its errors are returned as
/// is.
pub fn get_extra_account_metas_for_transfer_hook(
    mint: Pubkey,
    mint_data: &[u8],
    context: TransferHookContext,
    fetch_account_data: impl Fn(Pubkey) -> AccountDataResult,
) -> std::result::Result<Vec<AccountMeta>, AccountFetchError> {
    let mint_state = StateWithExtensions::<spl_token_2022::state::Mint>::unpack(mint_data)?;
    let Some(hook_program_id) = transfer_hook::get_program_id(&mint_state) else {
        return Ok(vec![]);
    };

    let mut instruction = spl_token_2022::instruction::transfer_checked(
        &spl_token_2022::ID,
        &context.source,
        &mint,
        &context.destination,
        &context.authority,
        &[],
        context.amount,
        mint_state.base.decimals,
    )?;

    complete(add_extra_account_metas_for_execute(
        &mut instruction,
        &hook_program_id,
        &context.source,
        &mint,
        &context.destination,
        &context.authority,
        context.amount,
        |address| ready(fetch_account_data(address)),
    ))?;

    // The first four are source, mint, destination and authority.
    Ok(instruction.accounts.split_off(4))
}

/// Runs a future that only ever waits on ready futures.
fn complete<T>(future: impl Future<Output = T>) -> T {
    let mut future = pin!(future);
    let mut context = Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(output) = future.as_mut().poll(&mut context) {
            return output;
        }
    }
}

#[cfg(test)]
mod tests {
    use anchor_lang::solana_program::program_pack::Pack;
    use anchor_spl::token_2022::spl_token_2022::{
        extension::{
            transfer_hook::TransferHook, BaseStateWithExtensionsMut, ExtensionType,
            StateWithExtensionsMut,
        },
        state::Mint,
    };
    use spl_tlv_account_resolution::{
        account::ExtraAccountMeta, seeds::Seed, state::ExtraAccountMetaList,
    };
    use spl_transfer_hook_interface::{
        get_extra_account_metas_address, instruction::ExecuteInstruction,
    };

    use super::*;

    /// A hook may derive its accounts from the transfer's source and
    /// destination, so they must be the real ones.
    #[test]
    fn hook_accounts_follow_the_transfer() {
        let [hook_program, mint, source, destination, authority] =
            std::array::from_fn(|_| Pubkey::new_unique());

        let space =
            ExtensionType::try_calculate_account_len::<Mint>(&[ExtensionType::TransferHook])
                .unwrap();
        let mut mint_data = vec![0; space];
        let mut mint_state =
            StateWithExtensionsMut::<Mint>::unpack_uninitialized(&mut mint_data).unwrap();
        mint_state.base = Mint {
            is_initialized: true,
            ..Mint::default()
        };
        mint_state.pack_base();
        mint_state.init_account_type().unwrap();
        mint_state
            .init_extension::<TransferHook>(true)
            .unwrap()
            .program_id = Some(hook_program).try_into().unwrap();

        let extra_metas = [ExtraAccountMeta::new_with_seeds(
            &[Seed::AccountKey { index: 0 }, Seed::AccountKey { index: 2 }],
            false,
            true,
        )
        .unwrap()];
        let mut validation = vec![0; ExtraAccountMetaList::size_of(extra_metas.len()).unwrap()];
        ExtraAccountMetaList::init::<ExecuteInstruction>(&mut validation, &extra_metas).unwrap();

        let metas = get_extra_account_metas_for_transfer_hook(
            mint,
            &mint_data,
            TransferHookContext {
                source,
                destination,
                authority,
                amount: 100,
            },
            |_| Ok(Some(validation.clone())),
        )
        .unwrap();

        let derived =
            Pubkey::find_program_address(&[source.as_ref(), destination.as_ref()], &hook_program).0;
        assert_eq!(metas[0], AccountMeta::new(derived, false));
        assert_eq!(
            metas[2].pubkey,
            get_extra_account_metas_address(&mint, &hook_program)
        );
    }

    #[test]
    fn a_legacy_mint_needs_no_hook_accounts() {
        let mut mint_data = vec![0; Mint::LEN];
        Mint {
            is_initialized: true,
            ..Mint::default()
        }
        .pack_into_slice(&mut mint_data);

        let context = TransferHookContext {
            source: Pubkey::new_unique(),
            destination: Pubkey::new_unique(),
            authority: Pubkey::new_unique(),
            amount: 1,
        };
        let metas = get_extra_account_metas_for_transfer_hook(
            Pubkey::new_unique(),
            &mint_data,
            context,
            |_| Ok(None),
        )
        .unwrap();
        assert!(metas.is_empty());
    }
}
