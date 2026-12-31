//! How a swap's trading fee is charged and shared.
use anchor_lang::prelude::*;

use crate::{
    CollectFeeMode, FilledAmountResult, LBError, Rounding, BASIS_POINT_MAX, FEE_DENOMINATOR,
    HOST_FEE_BPS, LIMIT_ORDER_FEE_SHARE,
};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct FeeMode {
    pub fees_on_input: bool,
    pub fees_on_token_x: bool,
    /// The swap passes a host fee account.
    pub has_referral: bool,
}

impl FeeMode {
    pub fn get_fee_mode(
        collect_fee_mode: u8,
        swap_for_y: bool,
        has_referral: bool,
    ) -> Result<FeeMode> {
        let collect_fee_mode = CollectFeeMode::try_from(collect_fee_mode)
            .map_err(|_| LBError::InvalidCollectFeeMode)?;

        let (fees_on_input, fees_on_token_x) = match (collect_fee_mode, swap_for_y) {
            (CollectFeeMode::InputOnly, true) => (true, true),
            (CollectFeeMode::InputOnly, false) => (true, false),
            (CollectFeeMode::OnlyY, true) => (false, false),
            (CollectFeeMode::OnlyY, false) => (true, false),
        };

        Ok(FeeMode {
            fees_on_input,
            fees_on_token_x,
            has_referral,
        })
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SplitFees {
    pub mm_fee: u64,
    pub protocol_fee: u64,
    pub limit_order_fee: u64,
    pub host_fee: u64,
}

pub fn safe_mul_div_cast_from_u64_to_u64(
    x: u64,
    y: u64,
    denominator: u64,
    rounding: Rounding,
) -> Result<u64> {
    let product = u128::from(x) * u128::from(y);
    let denominator = u128::from(denominator);
    require!(denominator != 0, LBError::MathOverflow);

    let result = match rounding {
        Rounding::Up => product.div_ceil(denominator),
        Rounding::Down => product / denominator,
    };

    Ok(u64::try_from(result).map_err(|_| LBError::TypeCastFailed)?)
}

/// Splits `trading_fee` out of an amount that includes it: `(amount, fee)`.
pub fn get_excluded_fee_amount(
    trade_fee_numerator: u64,
    included_fee_amount: u64,
) -> Result<(u64, u64)> {
    let trading_fee = safe_mul_div_cast_from_u64_to_u64(
        included_fee_amount,
        trade_fee_numerator,
        FEE_DENOMINATOR,
        Rounding::Up,
    )?;
    let excluded_fee_amount = included_fee_amount
        .checked_sub(trading_fee)
        .ok_or(LBError::MathOverflow)?;
    Ok((excluded_fee_amount, trading_fee))
}

/// Adds the trading fee on top of an amount: `(amount, fee)`.
pub fn get_included_fee_amount(
    trade_fee_numerator: u64,
    excluded_fee_amount: u64,
) -> Result<(u64, u64)> {
    let denominator = FEE_DENOMINATOR
        .checked_sub(trade_fee_numerator)
        .ok_or(LBError::MathOverflow)?;
    let included_fee_amount = safe_mul_div_cast_from_u64_to_u64(
        excluded_fee_amount,
        FEE_DENOMINATOR,
        denominator,
        Rounding::Up,
    )?;
    let fee_amount = included_fee_amount
        .checked_sub(excluded_fee_amount)
        .ok_or(LBError::MathOverflow)?;
    Ok((included_fee_amount, fee_amount))
}

/// `(amount * numerator / denominator, the rest)`
pub fn calculate_shared_amounts(
    amount: u64,
    numerator: u64,
    denominator: u64,
    rounding: Rounding,
) -> Result<(u64, u64)> {
    if numerator == 0 {
        return Ok((0, amount));
    }
    let first_amount = safe_mul_div_cast_from_u64_to_u64(amount, numerator, denominator, rounding)?;
    let second_amount = amount
        .checked_sub(first_amount)
        .ok_or(LBError::MathOverflow)?;
    Ok((first_amount, second_amount))
}

pub fn split_fees(
    trading_fee: u64,
    fee_mode: &FeeMode,
    protocol_fee_bps: u16,
    filled_amount_result: &FilledAmountResult,
) -> Result<SplitFees> {
    // A fee that eats the whole input fills nothing and goes to the protocol.
    if filled_amount_result.amount_in == 0 {
        return Ok(SplitFees {
            protocol_fee: trading_fee,
            ..SplitFees::default()
        });
    }

    let (total_mm_fee, total_limit_order_fee) = calculate_shared_amounts(
        trading_fee,
        filled_amount_result.mm_amount_in,
        filled_amount_result.amount_in,
        Rounding::Up,
    )?;

    let (protocol_fee_on_mm_fee, mm_fee) = calculate_shared_amounts(
        total_mm_fee,
        protocol_fee_bps.into(),
        BASIS_POINT_MAX.into(),
        Rounding::Down,
    )?;

    // Limit order input rounded down to zero output fills no maker, so the
    // protocol takes its fee.
    let has_limit_order_out = filled_amount_result.has_limit_order_out();
    let (limit_order_fee, protocol_fee_on_limit_order_fee) = if has_limit_order_out {
        calculate_shared_amounts(
            total_limit_order_fee,
            LIMIT_ORDER_FEE_SHARE.into(),
            BASIS_POINT_MAX.into(),
            Rounding::Down,
        )?
    } else {
        (0, total_limit_order_fee)
    };

    let host_fee = if fee_mode.has_referral {
        let host_share = |amount| {
            calculate_shared_amounts(
                amount,
                HOST_FEE_BPS.into(),
                BASIS_POINT_MAX.into(),
                Rounding::Down,
            )
        };
        let (mm_host_fee, _) = host_share(protocol_fee_on_mm_fee)?;

        if has_limit_order_out {
            let (virtual_protocol_fee, _) = calculate_shared_amounts(
                total_limit_order_fee,
                protocol_fee_bps.into(),
                BASIS_POINT_MAX.into(),
                Rounding::Down,
            )?;
            let (limit_order_host_fee, _) = host_share(virtual_protocol_fee)?;

            mm_host_fee
                .checked_add(limit_order_host_fee.min(protocol_fee_on_limit_order_fee))
                .ok_or(LBError::MathOverflow)?
        } else {
            mm_host_fee
        }
    } else {
        0
    };

    let protocol_fee = protocol_fee_on_mm_fee
        .checked_add(protocol_fee_on_limit_order_fee)
        .and_then(|fee| fee.checked_sub(host_fee))
        .ok_or(LBError::MathOverflow)?;

    Ok(SplitFees {
        mm_fee,
        protocol_fee,
        limit_order_fee,
        host_fee,
    })
}
