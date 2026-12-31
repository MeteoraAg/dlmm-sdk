//! What a limit order has filled and what cancelling it pays.
use std::collections::HashMap;

use anchor_lang::{error::ErrorCode, prelude::*, solana_program::pubkey::Pubkey, Discriminator};

use crate::{
    calculate_shared_amounts, derive_bin_array_pda,
    dlmm::{
        accounts::{BinArray, LimitOrder},
        types::{Bin, LimitOrderBinData},
    },
    CollectFeeMode, LBError, LimitOrderStatus, Rounding,
};

/// One bin of a limit order. Amounts are before transfer fees.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LimitOrderBinResult {
    pub bin_id: i32,
    pub is_ask: bool,
    /// Already cancelled.
    pub is_empty: bool,
    pub status: LimitOrderStatus,
    pub deposit_amount: u64,
    pub fulfilled_amount: u64,
    pub unfilled_amount: u64,
    /// What the fulfilled amount was swapped into.
    pub swapped_amount: u64,
    pub fee_x: u64,
    pub fee_y: u64,
}

impl LimitOrderBinResult {
    /// What cancelling the bin pays in token X.
    pub fn withdrawable_x(&self) -> Result<u64> {
        let amount = if self.is_ask {
            self.unfilled_amount
        } else {
            self.swapped_amount
        };
        Ok(amount
            .checked_add(self.fee_x)
            .ok_or(LBError::MathOverflow)?)
    }

    /// What cancelling the bin pays in token Y.
    pub fn withdrawable_y(&self) -> Result<u64> {
        let amount = if self.is_ask {
            self.swapped_amount
        } else {
            self.unfilled_amount
        };
        Ok(amount
            .checked_add(self.fee_y)
            .ok_or(LBError::MathOverflow)?)
    }
}

/// The sums over a limit order's bins, by token.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct LimitOrderSummary {
    pub total_deposit_x: u64,
    pub total_deposit_y: u64,
    pub total_filled_x: u64,
    pub total_filled_y: u64,
    pub total_unfilled_x: u64,
    pub total_unfilled_y: u64,
    pub total_swapped_x: u64,
    pub total_swapped_y: u64,
    pub total_fee_x: u64,
    pub total_fee_y: u64,
    pub withdrawable_x: u64,
    pub withdrawable_y: u64,
}

impl LimitOrderSummary {
    fn add(&mut self, bin: &LimitOrderBinResult) -> Result<()> {
        let add = |total: &mut u64, amount: u64| -> Result<()> {
            *total = total.checked_add(amount).ok_or(LBError::MathOverflow)?;
            Ok(())
        };
        if bin.is_ask {
            add(&mut self.total_deposit_x, bin.deposit_amount)?;
            add(&mut self.total_filled_x, bin.fulfilled_amount)?;
            add(&mut self.total_unfilled_x, bin.unfilled_amount)?;
            add(&mut self.total_swapped_y, bin.swapped_amount)?;
        } else {
            add(&mut self.total_deposit_y, bin.deposit_amount)?;
            add(&mut self.total_filled_y, bin.fulfilled_amount)?;
            add(&mut self.total_unfilled_y, bin.unfilled_amount)?;
            add(&mut self.total_swapped_x, bin.swapped_amount)?;
        }
        add(&mut self.total_fee_x, bin.fee_x)?;
        add(&mut self.total_fee_y, bin.fee_y)?;
        add(&mut self.withdrawable_x, bin.withdrawable_x()?)?;
        add(&mut self.withdrawable_y, bin.withdrawable_y()?)?;
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct ParsedLimitOrder {
    pub limit_order: LimitOrder,
    pub bins: Vec<LimitOrderBinResult>,
    pub summary: LimitOrderSummary,
}

impl ParsedLimitOrder {
    /// `data` is the raw account data, `bin_arrays` is by address and
    /// `collect_fee_mode` is the pair's.
    pub fn parse(
        data: &[u8],
        bin_arrays: &HashMap<Pubkey, BinArray>,
        collect_fee_mode: u8,
    ) -> Result<Self> {
        let collect_fee_mode =
            CollectFeeMode::try_from(collect_fee_mode).map_err(|_| LBError::TypeCastFailed)?;
        let (limit_order, bin_data) = LimitOrder::split_data(data)?;

        let mut bins = Vec::with_capacity(bin_data.len());
        let mut summary = LimitOrderSummary::default();
        for order in bin_data {
            let index = BinArray::bin_id_to_bin_array_index(order.bin_id)?;
            let address = derive_bin_array_pda(limit_order.lb_pair, index.into());
            let bin = bin_arrays
                .get(&address)
                .ok_or(ErrorCode::AccountNotEnoughKeys)?
                .get_bin(order.bin_id)?;

            let result = bin.get_cancel_limit_order_result(&order, collect_fee_mode)?;
            summary.add(&result)?;
            bins.push(result);
        }

        Ok(Self {
            limit_order,
            bins,
            summary,
        })
    }
}

impl LimitOrder {
    /// The header and the bins of the raw account data.
    pub fn split_data(data: &[u8]) -> Result<(LimitOrder, Vec<LimitOrderBinData>)> {
        let data = data
            .strip_prefix(LimitOrder::DISCRIMINATOR)
            .ok_or(ErrorCode::AccountDiscriminatorMismatch)?;
        let (header, bins) = data
            .split_at_checked(size_of::<LimitOrder>())
            .ok_or(ErrorCode::AccountDidNotDeserialize)?;
        let header: LimitOrder = bytemuck::pod_read_unaligned(header);

        let count = usize::from(header.bin_count);
        let bins: Vec<_> = bins
            .chunks_exact(size_of::<LimitOrderBinData>())
            .take(count)
            .map(bytemuck::pod_read_unaligned)
            .collect();
        require!(bins.len() == count, ErrorCode::AccountDidNotDeserialize);

        Ok((header, bins))
    }
}

impl Bin {
    /// What cancelling `order` would do with this bin.
    pub fn get_cancel_limit_order_result(
        &self,
        order: &LimitOrderBinData,
        collect_fee_mode: CollectFeeMode,
    ) -> Result<LimitOrderBinResult> {
        let status = self.get_limit_order_status(order.age)?;

        let (fulfilled_amount, unfilled_amount) = match status {
            LimitOrderStatus::NotFilled => (0, order.amount),
            LimitOrderStatus::PartialFilled => {
                // Rounding up the unfilled part favours those who cancel later.
                let (unfilled, fulfilled) = calculate_shared_amounts(
                    order.amount,
                    self.processed_order_remaining_amount,
                    self.total_processing_order_amount,
                    Rounding::Up,
                )?;
                (fulfilled, unfilled)
            }
            LimitOrderStatus::Fulfilled => (order.amount, 0),
        };

        let is_ask = order.is_ask != 0;
        let swapped_amount =
            Bin::get_amount_in(self.price, fulfilled_amount, !is_ask, Rounding::Down)?;

        let (bin_fee, bin_fulfilled_amount) = if is_ask {
            (self.limit_order_fee_ask_side, self.fulfilled_order_amount_x)
        } else {
            (self.limit_order_fee_bid_side, self.fulfilled_order_amount_y)
        };
        let (fee, _) = calculate_shared_amounts(
            bin_fee,
            fulfilled_amount,
            bin_fulfilled_amount,
            Rounding::Down,
        )?;
        // The fee is in the token the order was filled with, unless the pair
        // collects in Y only.
        let (fee_x, fee_y) = match collect_fee_mode {
            CollectFeeMode::InputOnly if !is_ask => (fee, 0),
            _ => (0, fee),
        };

        Ok(LimitOrderBinResult {
            bin_id: order.bin_id,
            is_ask,
            is_empty: order.amount == 0 && order.age == 0,
            status,
            deposit_amount: order.amount,
            fulfilled_amount,
            unfilled_amount,
            swapped_amount,
            fee_x,
            fee_y,
        })
    }
}
