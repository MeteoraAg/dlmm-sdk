use anchor_lang::{prelude::*, solana_program::pubkey::Pubkey};
use anchor_spl::{token::spl_token, token_2022::spl_token_2022};
use ruint::aliases::U1024;

use crate::{
    dlmm::accounts::{BinArray, BinArrayBitmapExtension, LbPair},
    safe_mul_div_cast_from_u64_to_u64, FunctionType, LBError, PairStatus, PairType, Rounding,
    TokenProgramFlags, BASIS_POINT_MAX, BIN_ARRAY_BITMAP_SIZE, FEE_DENOMINATOR, MAX_FEE_RATE,
};

impl LbPair {
    pub fn status(&self) -> Result<PairStatus> {
        Ok(PairStatus::try_from(self.status).map_err(|_| LBError::TypeCastFailed)?)
    }

    pub fn pair_type(&self) -> Result<PairType> {
        Ok(PairType::try_from(self.pair_type).map_err(|_| LBError::InvalidPoolType)?)
    }

    /// A pair supports either limit orders or liquidity mining, never both.
    pub fn is_support_limit_order(&self) -> Result<bool> {
        let function_type = FunctionType::try_from(self.parameters.function_type)
            .map_err(|_| LBError::TypeCastFailed)?;

        Ok(match function_type {
            FunctionType::Undetermined => self
                .reward_infos
                .iter()
                .all(|reward| reward.mint == Pubkey::default()),
            FunctionType::LiquidityMining => false,
            FunctionType::LimitOrder => true,
        })
    }

    /// The token programs of mint X and mint Y.
    pub fn get_token_programs(&self) -> Result<[Pubkey; 2]> {
        let token_program = |flag| -> Result<Pubkey> {
            let flag = TokenProgramFlags::try_from(flag).map_err(|_| LBError::TypeCastFailed)?;
            Ok(match flag {
                TokenProgramFlags::TokenProgram => spl_token::ID,
                TokenProgramFlags::TokenProgram2022 => spl_token_2022::ID,
            })
        };

        Ok([
            token_program(self.token_mint_x_program_flag)?,
            token_program(self.token_mint_y_program_flag)?,
        ])
    }

    pub fn swap_for_y(&self, out_token_mint: Pubkey) -> bool {
        out_token_mint == self.token_y_mint
    }

    pub fn advance_active_bin(&mut self, swap_for_y: bool) -> Result<()> {
        let next_active_bin_id = if swap_for_y {
            self.active_id.checked_sub(1)
        } else {
            self.active_id.checked_add(1)
        }
        .ok_or(LBError::MathOverflow)?;

        require!(
            next_active_bin_id >= self.parameters.min_bin_id
                && next_active_bin_id <= self.parameters.max_bin_id,
            LBError::PairInsufficientLiquidity
        );
        self.active_id = next_active_bin_id;

        Ok(())
    }

    /// In `FEE_DENOMINATOR` units, as are the other fee rates.
    pub fn get_base_fee(&self) -> Result<u128> {
        let fee = u128::from(self.parameters.base_factor)
            .checked_mul(self.bin_step.into())
            .and_then(|fee| fee.checked_mul(10))
            .and_then(|fee| {
                fee.checked_mul(10u128.pow(self.parameters.base_fee_power_factor.into()))
            })
            .ok_or(LBError::MathOverflow)?;
        Ok(fee)
    }

    pub fn get_variable_fee(&self) -> Result<u128> {
        if self.parameters.variable_fee_control == 0 {
            return Ok(0);
        }

        let fee = u128::from(self.v_parameters.volatility_accumulator)
            .checked_mul(self.bin_step.into())
            .and_then(|va_bin| va_bin.checked_pow(2))
            .and_then(|square| square.checked_mul(self.parameters.variable_fee_control.into()))
            .and_then(|fee| fee.checked_add(99_999_999_999))
            .ok_or(LBError::MathOverflow)?;
        Ok(fee / 100_000_000_000)
    }

    pub fn get_total_fee(&self) -> Result<u128> {
        let total_fee = self
            .get_base_fee()?
            .checked_add(self.get_variable_fee()?)
            .ok_or(LBError::MathOverflow)?;
        Ok(total_fee.min(MAX_FEE_RATE.into()))
    }

    pub fn get_total_trading_fee_numerator(&self) -> Result<u64> {
        Ok(u64::try_from(self.get_total_fee()?).map_err(|_| LBError::TypeCastFailed)?)
    }

    /// The fee on top of an amount that does not include it.
    pub fn compute_fee(&self, amount: u64) -> Result<u64> {
        let total_fee = self.get_total_trading_fee_numerator()?;
        let denominator = FEE_DENOMINATOR
            .checked_sub(total_fee)
            .ok_or(LBError::MathOverflow)?;
        safe_mul_div_cast_from_u64_to_u64(amount, total_fee, denominator, Rounding::Up)
    }

    /// The fee inside an amount that includes it.
    pub fn compute_fee_from_amount(&self, amount_with_fees: u64) -> Result<u64> {
        safe_mul_div_cast_from_u64_to_u64(
            amount_with_fees,
            self.get_total_trading_fee_numerator()?,
            FEE_DENOMINATOR,
            Rounding::Up,
        )
    }

    pub fn compute_protocol_fee(&self, fee_amount: u64) -> Result<u64> {
        safe_mul_div_cast_from_u64_to_u64(
            fee_amount,
            self.parameters.protocol_share.into(),
            BASIS_POINT_MAX.into(),
            Rounding::Down,
        )
    }

    /// Starts the volatility state of a swap made at `current_timestamp`.
    pub fn update_references(&mut self, current_timestamp: i64) -> Result<()> {
        let elapsed = current_timestamp
            .checked_sub(self.v_parameters.last_update_timestamp)
            .ok_or(LBError::MathOverflow)?;

        if elapsed >= i64::from(self.parameters.filter_period) {
            self.v_parameters.index_reference = self.active_id;

            if elapsed < i64::from(self.parameters.decay_period) {
                let volatility_reference = self
                    .v_parameters
                    .volatility_accumulator
                    .checked_mul(self.parameters.reduction_factor.into())
                    .ok_or(LBError::MathOverflow)?;
                self.v_parameters.volatility_reference =
                    volatility_reference / u32::from(BASIS_POINT_MAX);
            } else {
                self.v_parameters.volatility_reference = 0;
            }
        }

        Ok(())
    }

    /// Sets the volatility of the active bin, before its liquidity is swapped.
    pub fn update_volatility_accumulator(&mut self) -> Result<()> {
        let delta_id = (i64::from(self.v_parameters.index_reference) - i64::from(self.active_id))
            .unsigned_abs();
        let volatility_accumulator = delta_id
            .checked_mul(BASIS_POINT_MAX.into())
            .and_then(|delta| delta.checked_add(self.v_parameters.volatility_reference.into()))
            .ok_or(LBError::MathOverflow)?;

        let max = self.parameters.max_volatility_accumulator;
        self.v_parameters.volatility_accumulator = volatility_accumulator.min(max.into()) as u32;

        Ok(())
    }

    /// Whether the bin array is tracked by the bitmap extension, not the pair.
    pub fn is_overflow_default_bin_array_bitmap(&self, bin_array_index: i32) -> bool {
        !(-BIN_ARRAY_BITMAP_SIZE..BIN_ARRAY_BITMAP_SIZE).contains(&bin_array_index)
    }

    fn get_next_bin_array_index_with_liquidity_internal(
        &self,
        swap_for_y: bool,
        start_array_index: i32,
    ) -> (i32, bool) {
        let bitmap = U1024::from_limbs(self.bin_array_bitmap);
        let offset = (start_array_index + BIN_ARRAY_BITMAP_SIZE) as usize;

        if swap_for_y {
            let shifted = bitmap << (U1024::BITS - 1 - offset);
            if shifted == U1024::ZERO {
                (-BIN_ARRAY_BITMAP_SIZE - 1, false)
            } else {
                (start_array_index - shifted.leading_zeros() as i32, true)
            }
        } else {
            let shifted = bitmap >> offset;
            if shifted == U1024::ZERO {
                (BIN_ARRAY_BITMAP_SIZE, false)
            } else {
                (start_array_index + shifted.trailing_zeros() as i32, true)
            }
        }
    }

    fn shift_active_bin(&mut self, swap_for_y: bool, bin_array_index: i32) -> Result<()> {
        let (lower_bin_id, upper_bin_id) =
            BinArray::get_bin_array_lower_upper_bin_id(bin_array_index)?;
        self.active_id = if swap_for_y {
            upper_bin_id
        } else {
            lower_bin_id
        };
        Ok(())
    }

    fn next_bin_array_index_with_liquidity_from_extension(
        swap_for_y: bool,
        bin_array_index: i32,
        bitmap_extension: Option<&BinArrayBitmapExtension>,
    ) -> Result<(i32, bool)> {
        bitmap_extension
            .ok_or(LBError::BitmapExtensionAccountIsNotProvided)?
            .next_bin_array_index_with_liquidity(swap_for_y, bin_array_index)
    }

    fn next_bin_array_index_from_internal_to_extension(
        &mut self,
        swap_for_y: bool,
        current_array_index: i32,
        start_array_index: i32,
        bitmap_extension: Option<&BinArrayBitmapExtension>,
    ) -> Result<()> {
        let (mut bin_array_index, is_non_zero) =
            self.get_next_bin_array_index_with_liquidity_internal(swap_for_y, start_array_index);
        if !is_non_zero {
            (bin_array_index, _) = Self::next_bin_array_index_with_liquidity_from_extension(
                swap_for_y,
                bin_array_index,
                bitmap_extension,
            )?;
        }
        if current_array_index != bin_array_index {
            self.shift_active_bin(swap_for_y, bin_array_index)?;
        }
        Ok(())
    }

    /// Moves `active_id` to the edge of the next bin array with liquidity, or
    /// leaves it where it is when its own bin array has some.
    pub fn next_bin_array_index_with_liquidity(
        &mut self,
        swap_for_y: bool,
        bitmap_extension: Option<&BinArrayBitmapExtension>,
    ) -> Result<()> {
        let start_array_index = BinArray::bin_id_to_bin_array_index(self.active_id)?;

        if !self.is_overflow_default_bin_array_bitmap(start_array_index) {
            return self.next_bin_array_index_from_internal_to_extension(
                swap_for_y,
                start_array_index,
                start_array_index,
                bitmap_extension,
            );
        }

        let (bin_array_index, is_non_zero) =
            Self::next_bin_array_index_with_liquidity_from_extension(
                swap_for_y,
                start_array_index,
                bitmap_extension,
            )?;
        if !is_non_zero {
            return self.next_bin_array_index_from_internal_to_extension(
                swap_for_y,
                start_array_index,
                bin_array_index,
                bitmap_extension,
            );
        }
        if start_array_index != bin_array_index {
            self.shift_active_bin(swap_for_y, bin_array_index)?;
        }
        Ok(())
    }
}
