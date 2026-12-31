//! The program's fixed point math.
use anchor_lang::prelude::*;
use ruint::aliases::U256;

use crate::{LBError, BASIS_POINT_MAX, MAX_BIN_ID_PER_BIN_STEP};

/// Fraction bits of the Q64.64 prices.
pub const SCALE_OFFSET: u8 = 64;
pub const ONE: u128 = 1 << SCALE_OFFSET;

const MAX_EXPONENTIAL: u32 = 0x80000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rounding {
    Up,
    Down,
}

/// `x * y / denominator`
pub fn mul_div(x: u128, y: u128, denominator: u128, rounding: Rounding) -> Option<u128> {
    if denominator == 0 {
        return None;
    }

    let product = U256::from(x).checked_mul(U256::from(y))?;
    let denominator = U256::from(denominator);

    match rounding {
        Rounding::Up => product.div_ceil(denominator).try_into().ok(),
        Rounding::Down => (product / denominator).try_into().ok(),
    }
}

/// `(x * y) >> offset`
pub fn mul_shr(x: u128, y: u128, offset: u8, rounding: Rounding) -> Option<u128> {
    mul_div(x, y, 1u128.checked_shl(offset.into())?, rounding)
}

/// `(x << offset) / y`
pub fn shl_div(x: u128, y: u128, offset: u8, rounding: Rounding) -> Option<u128> {
    mul_div(x, 1u128.checked_shl(offset.into())?, y, rounding)
}

fn cast<T: TryFrom<u128>>(value: Option<u128>) -> Result<T> {
    let value = value.ok_or(LBError::MathOverflow)?;
    Ok(T::try_from(value).map_err(|_| LBError::TypeCastFailed)?)
}

pub fn safe_mul_div_cast<T: TryFrom<u128>>(
    x: u128,
    y: u128,
    denominator: u128,
    rounding: Rounding,
) -> Result<T> {
    cast(mul_div(x, y, denominator, rounding))
}

pub fn safe_mul_shr_cast<T: TryFrom<u128>>(
    x: u128,
    y: u128,
    offset: u8,
    rounding: Rounding,
) -> Result<T> {
    cast(mul_shr(x, y, offset, rounding))
}

pub fn safe_shl_div_cast<T: TryFrom<u128>>(
    x: u128,
    y: u128,
    offset: u8,
    rounding: Rounding,
) -> Result<T> {
    cast(shl_div(x, y, offset, rounding))
}

/// `base ^ exp` in Q64.64. `None` when the result does not fit.
pub fn pow(base: u128, exp: i32) -> Option<u128> {
    if exp == 0 {
        return Some(ONE);
    }

    let mut invert = exp.is_negative();
    let exp = exp.unsigned_abs();
    if exp >= MAX_EXPONENTIAL {
        return None;
    }

    let mut squared_base = base;
    let mut result = ONE;

    // A base below one keeps every intermediate product within 128 bits.
    if squared_base >= result {
        squared_base = u128::MAX.checked_div(squared_base)?;
        invert = !invert;
    }

    for bit in 0..MAX_EXPONENTIAL.trailing_zeros() {
        if bit > 0 {
            squared_base = squared_base.checked_mul(squared_base)? >> SCALE_OFFSET;
        }
        if exp & (1 << bit) != 0 {
            result = result.checked_mul(squared_base)? >> SCALE_OFFSET;
        }
    }

    if result == 0 {
        return None;
    }
    if invert {
        result = u128::MAX.checked_div(result)?;
    }

    Some(result)
}

pub fn get_price_base_factor(bin_step: u16) -> Result<u128> {
    let bps = (u128::from(bin_step) << SCALE_OFFSET) / u128::from(BASIS_POINT_MAX);
    Ok(ONE.checked_add(bps).ok_or(LBError::MathOverflow)?)
}

/// The Q64.64 price of a bin, token Y per token X in raw amounts.
pub fn get_price_from_id(active_id: i32, bin_step: u16) -> Result<u128> {
    let base = get_price_base_factor(bin_step)?;
    Ok(pow(base, active_id).ok_or(LBError::MathOverflow)?)
}

/// The worst average price `swap_with_price_impact2` accepts. Its minimum
/// output is `Bin::get_amount_out` of the whole input at this price.
pub fn get_min_price_from_price_impact(
    active_id: i32,
    bin_step: u16,
    max_price_impact_bps: u16,
    swap_for_y: bool,
) -> Result<u128> {
    let spot_price = get_price_from_id(active_id, bin_step)?;
    let basis_point_max = u128::from(BASIS_POINT_MAX);
    let remaining = basis_point_max
        .checked_sub(max_price_impact_bps.into())
        .ok_or(LBError::MathOverflow)?;

    if swap_for_y {
        safe_mul_div_cast(spot_price, remaining, basis_point_max, Rounding::Up)
    } else {
        safe_mul_div_cast(spot_price, basis_point_max, remaining, Rounding::Down)
    }
}

/// The bin id range of a pair with this bin step.
pub fn get_min_max_bin_id_from_bin_step(bin_step: u16) -> Result<(i32, i32)> {
    let max_bin_id = MAX_BIN_ID_PER_BIN_STEP
        .checked_div(bin_step.into())
        .ok_or(LBError::MathOverflow)?;
    Ok((-max_bin_id, max_bin_id))
}
