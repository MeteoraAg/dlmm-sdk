use anyhow::{anyhow, Result};
use commons::{Rounding, BASIS_POINT_MAX, SCALE_OFFSET};
use rust_decimal::MathematicalOps;
use rust_decimal::{
    prelude::{FromPrimitive, ToPrimitive},
    Decimal,
};

pub fn compute_base_factor_from_fee_bps(bin_step: u16, fee_bps: u16) -> Result<(u16, u8)> {
    let computed_base_factor = fee_bps as f64 * 10_000.0f64 / bin_step as f64;

    if computed_base_factor > u16::MAX as f64 {
        let mut truncated_base_factor = computed_base_factor;
        let mut base_power_factor = 0u8;
        loop {
            if truncated_base_factor < u16::MAX as f64 {
                break;
            }

            let remainder = truncated_base_factor % 10.0;
            if remainder == 0.0 {
                base_power_factor += 1;
                truncated_base_factor /= 10.0;
            } else {
                return Err(anyhow!("have decimals"));
            }
        }

        Ok((truncated_base_factor as u16, base_power_factor))
    } else {
        // Sanity check
        let casted_base_factor = computed_base_factor as u16 as f64;
        if casted_base_factor != computed_base_factor {
            if casted_base_factor == u16::MAX as f64 {
                return Err(anyhow!("overflow"));
            }

            if casted_base_factor == 0.0f64 {
                return Err(anyhow!("underflow"));
            }

            if computed_base_factor.fract() != 0.0 {
                return Err(anyhow!("have decimals"));
            }

            return Err(anyhow!("unknown error"));
        }

        Ok((computed_base_factor as u16, 0u8))
    }
}

/// The bin id of `price` with its fraction. A price within rounding error of a
/// whole id is that bin.
fn get_fractional_id_from_price(bin_step: u16, price: &Decimal) -> Option<Decimal> {
    let bps = Decimal::from_u16(bin_step)?.checked_div(Decimal::from_u16(BASIS_POINT_MAX)?)?;
    let base = Decimal::ONE.checked_add(bps)?;

    let id = price.log10().checked_div(base.log10())?;
    let whole_id = id.round();

    if (id - whole_id).abs() < Decimal::new(1, 9) {
        Some(whole_id)
    } else {
        Some(id)
    }
}

pub fn get_precise_id_from_price(bin_step: u16, price: &Decimal) -> Option<i32> {
    let id = get_fractional_id_from_price(bin_step, price)?;

    if id.fract().is_zero() {
        id.to_i32()
    } else {
        None
    }
}

/// Calculate the bin id based on price. If the bin id is in between 2 bins, it will round up.
pub fn get_id_from_price(bin_step: u16, price: &Decimal, rounding: Rounding) -> Option<i32> {
    let id = get_fractional_id_from_price(bin_step, price)?;
    let id = match rounding {
        Rounding::Down => id.floor(),
        Rounding::Up => id.ceil(),
    };

    id.to_i32()
}

/// Convert Q64xQ64 price to human readable decimal. This is price per lamport.
pub fn q64x64_price_to_decimal(q64x64_price: u128) -> Option<Decimal> {
    let q_price = Decimal::from_u128(q64x64_price)?;
    let scale_off = Decimal::TWO.powu(SCALE_OFFSET.into());
    q_price.checked_div(scale_off)
}

/// price_per_lamport = price_per_token * 10 ** quote_token_decimal / 10 ** base_token_decimal
pub fn price_per_token_to_per_lamport(
    price_per_token: f64,
    base_token_decimal: u8,
    quote_token_decimal: u8,
) -> Option<Decimal> {
    let price_per_token = Decimal::from_f64(price_per_token)?;
    price_per_token
        .checked_mul(Decimal::TEN.powu(quote_token_decimal.into()))?
        .checked_div(Decimal::TEN.powu(base_token_decimal.into()))
}

/// price_per_token = price_per_lamport * 10 ** base_token_decimal / 10 ** quote_token_decimal, Solve for price_per_lamport
pub fn price_per_lamport_to_price_per_token(
    price_per_lamport: f64,
    base_token_decimal: u8,
    quote_token_decimal: u8,
) -> Option<Decimal> {
    let one_ui_base_token_amount = Decimal::TEN.powu(base_token_decimal.into());
    let one_ui_quote_token_amount = Decimal::TEN.powu(quote_token_decimal.into());
    let price_per_lamport = Decimal::from_f64(price_per_lamport)?;

    one_ui_base_token_amount
        .checked_mul(price_per_lamport)?
        .checked_div(one_ui_quote_token_amount)
}

pub fn fraction_to_bps(fraction: f64) -> u16 {
    (fraction * f64::from(BASIS_POINT_MAX)).round() as u16
}

pub fn min_amount_out_with_slippage(amount_out: u64, slippage_bps: u16) -> u64 {
    let bps = BASIS_POINT_MAX - slippage_bps;
    (u128::from(amount_out) * u128::from(bps) / u128::from(BASIS_POINT_MAX)) as u64
}

pub fn max_amount_in_with_slippage(amount_in: u64, slippage_bps: u16) -> u64 {
    let bps = u128::from(BASIS_POINT_MAX) + u128::from(slippage_bps);
    let max_amount_in = u128::from(amount_in) * bps / u128::from(BASIS_POINT_MAX);
    u64::try_from(max_amount_in).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_price_on_a_bin_is_that_bin() {
        for bin_step in [1, 10, 25, 100] {
            let base = 1.0 + f64::from(bin_step) / f64::from(BASIS_POINT_MAX);
            for bin_id in -3000..=300 {
                let ui_price = base.powi(bin_id) * 1_000.0;
                let price = price_per_token_to_per_lamport(ui_price, 9, 6).unwrap();

                for rounding in [Rounding::Up, Rounding::Down] {
                    let id = get_id_from_price(bin_step, &price, rounding);
                    assert_eq!(id, Some(bin_id), "bin step {bin_step}");
                }
                assert_eq!(get_precise_id_from_price(bin_step, &price), Some(bin_id));
            }
        }
    }

    #[test]
    fn a_price_between_two_bins_is_rounded() {
        let price = Decimal::new(10005, 4);
        assert_eq!(get_id_from_price(10, &price, Rounding::Down), Some(0));
        assert_eq!(get_id_from_price(10, &price, Rounding::Up), Some(1));
        assert_eq!(get_precise_id_from_price(10, &price), None);
    }

    #[test]
    fn a_fraction_is_the_nearest_bps() {
        assert_eq!(fraction_to_bps(0.57), 5700);
        assert_eq!(fraction_to_bps(0.69), 6900);
        assert_eq!(fraction_to_bps(1.0), 10_000);
    }

    #[test]
    fn slippage_bounds_hold_for_large_amounts() {
        let amount = 2_000_000_000_000_000;
        assert_eq!(
            min_amount_out_with_slippage(amount, 100),
            1_980_000_000_000_000
        );
        assert_eq!(
            max_amount_in_with_slippage(amount, 100),
            2_020_000_000_000_000
        );
        assert_eq!(max_amount_in_with_slippage(u64::MAX, 100), u64::MAX);
    }
}
