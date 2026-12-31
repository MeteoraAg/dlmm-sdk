use anchor_lang::prelude::*;

use crate::{
    dlmm::types::Bin, safe_mul_shr_cast, safe_shl_div_cast, LBError, LimitOrderStatus, Rounding,
    SCALE_OFFSET,
};

impl Bin {
    /// Everything the bin can pay out in this direction.
    pub fn get_max_amount_out(&self, swap_for_y: bool, support_limit_order: bool) -> Result<u64> {
        let mm_amount = self.get_mm_amount_out(swap_for_y);
        if !support_limit_order {
            return Ok(mm_amount);
        }

        let (open, processed) = self.get_current_limit_order_amounts(swap_for_y)?;
        let amount = open
            .checked_add(processed)
            .and_then(|limit_order| limit_order.checked_add(mm_amount))
            .ok_or(LBError::MathOverflow)?;
        Ok(amount)
    }

    pub(crate) fn get_mm_amount_out(&self, swap_for_y: bool) -> u64 {
        if swap_for_y {
            self.amount_y
        } else {
            self.amount_x
        }
    }

    /// The open and processed limit order amounts a swap in this direction
    /// fills.
    pub fn get_current_limit_order_amounts(&self, swap_for_y: bool) -> Result<(u64, u64)> {
        let pending = self
            .open_order_amount
            .checked_add(self.processed_order_remaining_amount)
            .ok_or(LBError::MathOverflow)?;
        let is_ask = self.limit_order_ask_side == 1;

        if pending == 0 || swap_for_y == is_ask {
            return Ok((0, 0));
        }
        Ok((
            self.open_order_amount,
            self.processed_order_remaining_amount,
        ))
    }

    pub fn get_amount_out(amount_in: u64, price: u128, swap_for_y: bool) -> Result<u64> {
        if swap_for_y {
            safe_mul_shr_cast(price, amount_in.into(), SCALE_OFFSET, Rounding::Down)
        } else {
            safe_shl_div_cast(amount_in.into(), price, SCALE_OFFSET, Rounding::Down)
        }
    }

    pub fn get_amount_in<T: TryFrom<u128>>(
        price: u128,
        amount_out: u64,
        swap_for_y: bool,
        rounding: Rounding,
    ) -> Result<T> {
        if swap_for_y {
            safe_shl_div_cast(amount_out.into(), price, SCALE_OFFSET, rounding)
        } else {
            safe_mul_shr_cast(amount_out.into(), price, SCALE_OFFSET, rounding)
        }
    }

    /// Liquidity mining pairs keep their two accumulators in the fields limit
    /// order pairs use for fulfilled amounts and fees.
    pub fn get_reward_per_token_stored(&self, reward_index: usize) -> Result<u128> {
        let (low, high) = match reward_index {
            0 => (self.fulfilled_order_amount_x, self.fulfilled_order_amount_y),
            1 => (self.limit_order_fee_ask_side, self.limit_order_fee_bid_side),
            _ => return Err(LBError::InvalidRewardIndex.into()),
        };
        Ok(u128::from(high) << 64 | u128::from(low))
    }

    /// The state of a limit order placed when the bin's order age was `age`.
    pub fn get_limit_order_status(&self, age: u32) -> Result<LimitOrderStatus> {
        if age == self.order_age {
            return Ok(LimitOrderStatus::NotFilled);
        }
        match self.order_age.checked_sub(age) {
            Some(1) => Ok(LimitOrderStatus::PartialFilled),
            Some(_) => Ok(LimitOrderStatus::Fulfilled),
            None => Err(LBError::UndeterminedError.into()),
        }
    }
}
