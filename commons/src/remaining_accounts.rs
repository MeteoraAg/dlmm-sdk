//! Remaining accounts of the instructions that take `RemainingAccountsInfo`.
use anchor_lang::{solana_program::instruction::AccountMeta, Result};

use crate::{LBError, NUM_REWARDS};

pub use crate::dlmm::types::{AccountsType, RemainingAccountsInfo, RemainingAccountsSlice};

/// Transfer hook accounts per transfer. Fill only what the instruction takes.
#[derive(Debug, Default, Clone)]
pub struct TransferHookAccounts {
    pub transfer_hook_x: Vec<AccountMeta>,
    pub transfer_hook_y: Vec<AccountMeta>,
    pub transfer_hook_reward: Vec<AccountMeta>,
    /// By reward index, for instructions that pay out every reward.
    pub transfer_hook_multi_reward: [Vec<AccountMeta>; NUM_REWARDS as usize],
    /// The host fee transfer of a swap.
    pub transfer_hook_referral: Vec<AccountMeta>,
}

/// The slices and accounts for `hooks`. Bin arrays, when the instruction needs
/// them, go after these accounts and have no slice.
pub fn remaining_accounts_from_hooks(
    hooks: &TransferHookAccounts,
) -> Result<(RemainingAccountsInfo, Vec<AccountMeta>)> {
    let mut lists = vec![
        (&hooks.transfer_hook_x, AccountsType::TransferHookX),
        (&hooks.transfer_hook_y, AccountsType::TransferHookY),
        (
            &hooks.transfer_hook_reward,
            AccountsType::TransferHookReward,
        ),
    ];
    for (index, accounts) in (0..).zip(&hooks.transfer_hook_multi_reward) {
        lists.push((accounts, AccountsType::TransferHookMultiReward(index)));
    }
    lists.push((
        &hooks.transfer_hook_referral,
        AccountsType::TransferHookReferral,
    ));

    let mut slices = vec![];
    let mut remaining_accounts = vec![];
    for (accounts, accounts_type) in lists {
        if accounts.is_empty() {
            continue;
        }
        slices.push(RemainingAccountsSlice {
            accounts_type,
            length: u8::try_from(accounts.len())
                .map_err(|_| LBError::InvalidRemainingAccountSlice)?,
        });
        remaining_accounts.extend_from_slice(accounts);
    }

    Ok((RemainingAccountsInfo { slices }, remaining_accounts))
}
