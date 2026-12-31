//! What a position holds and can claim, and the bin arrays it covers.
use std::collections::HashMap;

use anchor_lang::{
    error::ErrorCode,
    prelude::*,
    solana_program::{instruction::AccountMeta, pubkey::Pubkey},
    Discriminator,
};

use crate::{
    derive_bin_array_pda,
    dlmm::{
        accounts::{BinArray, LbPair, PositionV2},
        types::{Bin, FeeInfo, PositionBinData, UserRewardInfo},
    },
    safe_mul_div_cast, safe_mul_shr_cast, LBError, Rounding, NUM_REWARDS, SCALE_OFFSET,
};

const REWARDS: usize = NUM_REWARDS as usize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PositionBinAmounts {
    pub bin_id: i32,
    pub liquidity_share: u128,
    pub amount_x: u64,
    pub amount_y: u64,
    pub fee_x: u64,
    pub fee_y: u64,
    pub rewards: [u64; REWARDS],
}

/// A position with what it could withdraw and claim now, before transfer fees.
#[derive(Debug, Clone)]
pub struct DynamicPosition {
    pub lb_pair: Pubkey,
    pub owner: Pubkey,
    pub fee_owner: Pubkey,
    pub lower_bin_id: i32,
    pub upper_bin_id: i32,
    pub amount_x: u64,
    pub amount_y: u64,
    pub fee_x: u64,
    pub fee_y: u64,
    pub rewards: [u64; REWARDS],
    pub last_updated_at: i64,
    pub total_claimed_fee_x_amount: u64,
    pub total_claimed_fee_y_amount: u64,
    pub bins: Vec<PositionBinAmounts>,
}

impl DynamicPosition {
    /// `position_data` is the raw account data, which holds the bins past the
    /// first 70 after `PositionV2`. `bin_arrays` is by address.
    pub fn parse(
        position_data: &[u8],
        lb_pair: &LbPair,
        bin_arrays: &HashMap<Pubkey, BinArray>,
        current_timestamp: i64,
    ) -> Result<DynamicPosition> {
        let (position, position_bins) = split_position_data(position_data)?;
        let is_liquidity_mining = !lb_pair.is_support_limit_order()?;

        let mut result = DynamicPosition {
            lb_pair: position.lb_pair,
            owner: position.owner,
            fee_owner: position.fee_owner,
            lower_bin_id: position.lower_bin_id,
            upper_bin_id: position.upper_bin_id,
            amount_x: 0,
            amount_y: 0,
            fee_x: 0,
            fee_y: 0,
            rewards: [0; REWARDS],
            last_updated_at: position.last_updated_at,
            total_claimed_fee_x_amount: position.total_claimed_fee_x_amount,
            total_claimed_fee_y_amount: position.total_claimed_fee_y_amount,
            bins: Vec::with_capacity(position_bins.len()),
        };

        for (bin_id, data) in (position.lower_bin_id..).zip(position_bins) {
            let index = BinArray::bin_id_to_bin_array_index(bin_id)?;
            let address = derive_bin_array_pda(position.lb_pair, index.into());
            let bin = match bin_arrays.get(&address) {
                Some(bin_array) => *bin_array.get_bin(bin_id)?,
                // A bin without shares has nothing left to read from its array.
                None if data.liquidity_share == 0 => Bin::default(),
                None => return Err(ErrorCode::AccountNotEnoughKeys.into()),
            };

            let mut amounts = PositionBinAmounts {
                bin_id,
                liquidity_share: data.liquidity_share,
                amount_x: get_out_amount(data.liquidity_share, bin.amount_x, bin.liquidity_supply)?,
                amount_y: get_out_amount(data.liquidity_share, bin.amount_y, bin.liquidity_supply)?,
                fee_x: 0,
                fee_y: 0,
                rewards: [0; REWARDS],
            };
            (amounts.fee_x, amounts.fee_y) =
                get_claimable_fees(&bin, &data.fee_info, data.liquidity_share)?;

            if is_liquidity_mining {
                amounts.rewards = get_claimable_rewards(
                    &bin,
                    bin_id == lb_pair.active_id,
                    lb_pair,
                    &data.reward_info,
                    data.liquidity_share,
                    current_timestamp as u64,
                )?;
            }

            result.add(amounts)?;
        }

        Ok(result)
    }

    /// Whether the position holds no shares, fees or rewards.
    pub fn is_empty(&self) -> bool {
        self.bins.iter().all(|bin| {
            bin.liquidity_share == 0
                && bin.fee_x == 0
                && bin.fee_y == 0
                && bin.rewards == [0; REWARDS]
        })
    }

    fn add(&mut self, bin: PositionBinAmounts) -> Result<()> {
        let add = |total: &mut u64, amount: u64| -> Result<()> {
            *total = total.checked_add(amount).ok_or(LBError::MathOverflow)?;
            Ok(())
        };
        add(&mut self.amount_x, bin.amount_x)?;
        add(&mut self.amount_y, bin.amount_y)?;
        add(&mut self.fee_x, bin.fee_x)?;
        add(&mut self.fee_y, bin.fee_y)?;
        for (total, reward) in self.rewards.iter_mut().zip(bin.rewards) {
            add(total, reward)?;
        }
        self.bins.push(bin);
        Ok(())
    }
}

fn split_position_data(data: &[u8]) -> Result<(PositionV2, Vec<PositionBinData>)> {
    let data = data
        .strip_prefix(PositionV2::DISCRIMINATOR)
        .ok_or(ErrorCode::AccountDiscriminatorMismatch)?;
    let (position, extended) = data
        .split_at_checked(size_of::<PositionV2>())
        .ok_or(ErrorCode::AccountDidNotDeserialize)?;
    let position: PositionV2 = bytemuck::pod_read_unaligned(position);

    let width = (position.upper_bin_id - position.lower_bin_id + 1) as usize;
    let base = position
        .liquidity_shares
        .iter()
        .zip(&position.reward_infos)
        .zip(&position.fee_infos)
        .map(
            |((&liquidity_share, &reward_info), &fee_info)| PositionBinData {
                liquidity_share,
                reward_info,
                fee_info,
            },
        );
    let extended = extended
        .chunks_exact(size_of::<PositionBinData>())
        .map(bytemuck::pod_read_unaligned::<PositionBinData>);
    let bins: Vec<_> = base.chain(extended).take(width).collect();
    require!(bins.len() == width, ErrorCode::AccountDidNotDeserialize);

    Ok((position, bins))
}

/// A share of a bin's token amount.
pub fn get_out_amount(
    liquidity_share: u128,
    bin_token_amount: u64,
    liquidity_supply: u128,
) -> Result<u64> {
    if liquidity_supply == 0 {
        return Ok(0);
    }
    safe_mul_div_cast(
        liquidity_share,
        bin_token_amount.into(),
        liquidity_supply,
        Rounding::Down,
    )
}

fn get_earned(liquidity_share: u128, per_token_stored: u128, complete: u128) -> Result<u64> {
    if liquidity_share == 0 {
        return Ok(0);
    }
    safe_mul_shr_cast(
        liquidity_share >> SCALE_OFFSET,
        per_token_stored.wrapping_sub(complete),
        SCALE_OFFSET,
        Rounding::Down,
    )
}

/// The `(x, y)` fees a position can claim from a bin.
pub fn get_claimable_fees(
    bin: &Bin,
    fee_info: &FeeInfo,
    liquidity_share: u128,
) -> Result<(u64, u64)> {
    let claimable = |stored, complete, pending: u64| -> Result<u64> {
        let earned = get_earned(liquidity_share, stored, complete)?;
        Ok(earned.checked_add(pending).ok_or(LBError::MathOverflow)?)
    };

    Ok((
        claimable(
            bin.fee_amount_x_per_token_stored,
            fee_info.fee_x_per_token_complete,
            fee_info.fee_x_pending,
        )?,
        claimable(
            bin.fee_amount_y_per_token_stored,
            fee_info.fee_y_per_token_complete,
            fee_info.fee_y_pending,
        )?,
    ))
}

/// Claiming first accrues the active bin's rewards up to now; the other bins
/// accrued theirs when swaps crossed them.
fn get_claimable_rewards(
    bin: &Bin,
    is_active_bin: bool,
    lb_pair: &LbPair,
    reward_info: &UserRewardInfo,
    liquidity_share: u128,
    current_time: u64,
) -> Result<[u64; REWARDS]> {
    let mut rewards = [0; REWARDS];

    for (index, reward) in lb_pair.reward_infos.iter().enumerate() {
        if reward.mint == Pubkey::default() {
            continue;
        }
        let mut per_token_stored = bin.get_reward_per_token_stored(index)?;

        let supply = u64::try_from(bin.liquidity_supply >> SCALE_OFFSET)
            .map_err(|_| LBError::TypeCastFailed)?;
        if is_active_bin && supply > 0 {
            let elapsed = current_time
                .min(reward.reward_duration_end)
                .checked_sub(reward.last_update_time)
                .ok_or(LBError::MathOverflow)?;
            let accrued: u128 = safe_mul_div_cast(
                elapsed.into(),
                reward.reward_rate,
                supply.into(),
                Rounding::Down,
            )?;
            per_token_stored = per_token_stored.wrapping_add(accrued);
        }

        rewards[index] = get_earned(
            liquidity_share,
            per_token_stored,
            reward_info.reward_per_token_completes[index],
        )?
        .checked_add(reward_info.reward_pendings[index])
        .ok_or(LBError::MathOverflow)?;
    }

    Ok(rewards)
}

impl BinArray {
    /// Every bin array index from `lower_bin_id` to `upper_bin_id`.
    pub fn get_bin_array_indexes_coverage(
        lower_bin_id: i32,
        upper_bin_id: i32,
    ) -> Result<Vec<i32>> {
        let lower_index = Self::bin_id_to_bin_array_index(lower_bin_id)?;
        let upper_index = Self::bin_id_to_bin_array_index(upper_bin_id)?;
        Ok((lower_index..=upper_index).collect())
    }

    pub fn get_bin_array_account_metas_coverage(
        lower_bin_id: i32,
        upper_bin_id: i32,
        lb_pair: Pubkey,
    ) -> Result<Vec<AccountMeta>> {
        let indexes = Self::get_bin_array_indexes_coverage(lower_bin_id, upper_bin_id)?;
        Ok(indexes
            .into_iter()
            .map(|index| AccountMeta::new(derive_bin_array_pda(lb_pair, index.into()), false))
            .collect())
    }
}

impl PositionV2 {
    /// The addresses of every bin array the position covers.
    pub fn get_bin_array_keys_coverage(&self) -> Result<Vec<Pubkey>> {
        let metas = self.get_bin_array_accounts_meta_coverage()?;
        Ok(metas.into_iter().map(|meta| meta.pubkey).collect())
    }

    pub fn get_bin_array_accounts_meta_coverage(&self) -> Result<Vec<AccountMeta>> {
        self.get_bin_array_accounts_meta_coverage_by_chunk(self.lower_bin_id, self.upper_bin_id)
    }

    /// The bin arrays of a part of the position's range.
    pub fn get_bin_array_accounts_meta_coverage_by_chunk(
        &self,
        lower_bin_id: i32,
        upper_bin_id: i32,
    ) -> Result<Vec<AccountMeta>> {
        require!(
            lower_bin_id >= self.lower_bin_id && upper_bin_id <= self.upper_bin_id,
            LBError::InvalidPosition
        );
        BinArray::get_bin_array_account_metas_coverage(lower_bin_id, upper_bin_id, self.lb_pair)
    }
}
