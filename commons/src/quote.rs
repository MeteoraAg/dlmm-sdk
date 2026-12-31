//! Off-chain swap quotes, for one bin and for a whole pair.
use std::collections::HashMap;

use anchor_lang::{error::ErrorCode, prelude::*, solana_program::pubkey::Pubkey};

use crate::{
    calculate_transfer_fee_excluded_amount, calculate_transfer_fee_included_amount,
    derive_bin_array_pda,
    dlmm::{
        accounts::{BinArray, BinArrayBitmapExtension, LbPair},
        types::Bin,
    },
    get_excluded_fee_amount, get_included_fee_amount, get_min_price_from_price_impact, split_fees,
    validate_swap_access, FeeMode, LBError, Rounding, SplitFees,
};

/// What a bin fills of an input that carries no trading fee.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct FilledAmountResult {
    pub amount_in: u64,
    pub amount_left: u64,
    pub out_amount: u64,
    pub mm_amount_in: u64,
    pub mm_amount_out: u64,
    pub processed_order_amount_out: u64,
    pub open_order_amount_out: u64,
}

impl FilledAmountResult {
    pub fn get_fulfilled_order_amount(&self) -> Result<u64> {
        let amount = self
            .processed_order_amount_out
            .checked_add(self.open_order_amount_out)
            .ok_or(LBError::MathOverflow)?;
        Ok(amount)
    }

    pub fn has_limit_order_out(&self) -> bool {
        self.processed_order_amount_out > 0 || self.open_order_amount_out > 0
    }
}

/// A swap against one bin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SwapStepResult {
    pub included_fee_amount_in: u64,
    pub excluded_fee_out_amount: u64,
    pub mm_fee: u64,
    pub protocol_fee: u64,
    pub limit_order_fee: u64,
    pub host_fee: u64,
    pub filled_amount_result: FilledAmountResult,
    pub is_exact_out_amount: bool,
}

struct SwapAmountFromInput {
    amount_in: u64,
    amount_left: u64,
    out_amount: u64,
}

impl Bin {
    /// `amount_in` is what is left to swap; the bin takes as much as it can.
    /// The fee rate is the one in `lb_pair`, so update its volatility
    /// accumulator for this bin first.
    pub fn get_swap_result_exact_in(
        &self,
        amount_in: u64,
        fee_mode: &FeeMode,
        swap_for_y: bool,
        lb_pair: &LbPair,
        is_support_limit_order: bool,
    ) -> Result<SwapStepResult> {
        let trading_fee_numerator = lb_pair.get_total_trading_fee_numerator()?;
        let mut trading_fee = 0;

        let excluded_fee_amount_in = if fee_mode.fees_on_input {
            let (amount, fee) = get_excluded_fee_amount(trading_fee_numerator, amount_in)?;
            trading_fee = fee;
            amount
        } else {
            amount_in
        };

        let filled_amount_result = self.get_filled_amount_result_exact_in(
            excluded_fee_amount_in,
            swap_for_y,
            is_support_limit_order,
        )?;

        let included_fee_amount_in = if filled_amount_result.amount_left > 0 {
            let used = excluded_fee_amount_in
                .checked_sub(filled_amount_result.amount_left)
                .ok_or(LBError::MathOverflow)?;
            if fee_mode.fees_on_input {
                let (amount, fee) = get_included_fee_amount(trading_fee_numerator, used)?;
                trading_fee = fee;
                amount
            } else {
                used
            }
        } else {
            amount_in
        };

        let excluded_fee_out_amount = if fee_mode.fees_on_input {
            filled_amount_result.out_amount
        } else {
            let (amount, fee) =
                get_excluded_fee_amount(trading_fee_numerator, filled_amount_result.out_amount)?;
            trading_fee = fee;
            amount
        };

        let SplitFees {
            mm_fee,
            protocol_fee,
            limit_order_fee,
            host_fee,
        } = split_fees(
            trading_fee,
            fee_mode,
            lb_pair.parameters.protocol_share,
            &filled_amount_result,
        )?;

        Ok(SwapStepResult {
            included_fee_amount_in,
            excluded_fee_out_amount,
            mm_fee,
            protocol_fee,
            limit_order_fee,
            host_fee,
            filled_amount_result,
            is_exact_out_amount: false,
        })
    }

    /// `amount_in` is the input still available and `out_amount` the output
    /// still wanted. `is_exact_out_amount` says the bin reaches it.
    pub fn get_swap_result_exact_out(
        &self,
        amount_in: u64,
        fee_mode: &FeeMode,
        swap_for_y: bool,
        lb_pair: &LbPair,
        out_amount: u64,
        is_support_limit_order: bool,
    ) -> Result<SwapStepResult> {
        let trading_fee_numerator = lb_pair.get_total_trading_fee_numerator()?;
        let included_fee_amount_out = if fee_mode.fees_on_input {
            out_amount
        } else {
            get_included_fee_amount(trading_fee_numerator, out_amount)?.0
        };

        let max_amount_out = self.get_max_amount_out(swap_for_y, is_support_limit_order)?;

        if included_fee_amount_out >= max_amount_out {
            let mut result = self.get_swap_result_exact_in(
                amount_in,
                fee_mode,
                swap_for_y,
                lb_pair,
                is_support_limit_order,
            )?;
            require!(
                out_amount >= result.excluded_fee_out_amount,
                LBError::UndeterminedError
            );
            result.is_exact_out_amount = out_amount == result.excluded_fee_out_amount;
            return Ok(result);
        }

        let excluded_fee_amount_in =
            self.get_excluded_fee_amount_in(swap_for_y, included_fee_amount_out)?;
        let included_fee_amount_in = if fee_mode.fees_on_input {
            get_included_fee_amount(trading_fee_numerator, excluded_fee_amount_in)?.0
        } else {
            excluded_fee_amount_in
        };
        require!(
            amount_in >= included_fee_amount_in,
            LBError::InsufficientInAmount
        );

        let mut result = self.get_swap_result_exact_in(
            included_fee_amount_in,
            fee_mode,
            swap_for_y,
            lb_pair,
            is_support_limit_order,
        )?;
        require!(
            result.filled_amount_result.amount_left == 0,
            LBError::UndeterminedError
        );
        require!(
            result.excluded_fee_out_amount >= out_amount,
            LBError::UndeterminedError
        );

        // Rounding can pay out more than wanted. The program keeps the rest,
        // as protocol fee when the fee is on the output.
        let surplus = result.excluded_fee_out_amount - out_amount;
        result.excluded_fee_out_amount = out_amount;
        result.is_exact_out_amount = true;
        if !fee_mode.fees_on_input {
            result.protocol_fee = result
                .protocol_fee
                .checked_add(surplus)
                .ok_or(LBError::MathOverflow)?;
        }

        Ok(result)
    }

    fn get_excluded_fee_amount_in(
        &self,
        swap_for_y: bool,
        included_fee_amount_out: u64,
    ) -> Result<u64> {
        let (open, processed) = self.get_current_limit_order_amounts(swap_for_y)?;
        let mut amount_out_left = included_fee_amount_out;
        let mut amount_in = 0u64;

        for liquidity in [self.get_mm_amount_out(swap_for_y), processed, open] {
            let amount_out = amount_out_left.min(liquidity);
            let layer_amount_in: u64 =
                Bin::get_amount_in(self.price, amount_out, swap_for_y, Rounding::Up)?;
            amount_in = amount_in
                .checked_add(layer_amount_in)
                .ok_or(LBError::MathOverflow)?;
            amount_out_left -= amount_out;
            if amount_out_left == 0 {
                break;
            }
        }

        Ok(amount_in)
    }

    /// Fills the market making liquidity, then processed limit orders, then
    /// open ones.
    pub fn get_filled_amount_result_exact_in(
        &self,
        amount_in: u64,
        swap_for_y: bool,
        is_support_limit_order: bool,
    ) -> Result<FilledAmountResult> {
        let mm = self.calculate_filled_amount_exact_in(
            amount_in,
            self.get_mm_amount_out(swap_for_y),
            swap_for_y,
        )?;
        let mut result = FilledAmountResult {
            amount_in: mm.amount_in,
            amount_left: mm.amount_left,
            out_amount: mm.out_amount,
            mm_amount_in: mm.amount_in,
            mm_amount_out: mm.out_amount,
            processed_order_amount_out: 0,
            open_order_amount_out: 0,
        };
        if !is_support_limit_order || mm.amount_left == 0 {
            return Ok(result);
        }

        let (open, processed) = self.get_current_limit_order_amounts(swap_for_y)?;
        if open == 0 && processed == 0 {
            return Ok(result);
        }

        let processed =
            self.calculate_filled_amount_exact_in(mm.amount_left, processed, swap_for_y)?;
        result.processed_order_amount_out = processed.out_amount;
        let mut amount_left = processed.amount_left;
        let mut limit_order_amount_in = processed.amount_in;

        if amount_left > 0 {
            let open = self.calculate_filled_amount_exact_in(amount_left, open, swap_for_y)?;
            result.open_order_amount_out = open.out_amount;
            amount_left = open.amount_left;
            limit_order_amount_in = limit_order_amount_in
                .checked_add(open.amount_in)
                .ok_or(LBError::MathOverflow)?;
        }

        result.amount_left = amount_left;
        result.amount_in = result
            .mm_amount_in
            .checked_add(limit_order_amount_in)
            .ok_or(LBError::MathOverflow)?;
        result.out_amount = result
            .get_fulfilled_order_amount()?
            .checked_add(result.mm_amount_out)
            .ok_or(LBError::MathOverflow)?;

        Ok(result)
    }

    fn calculate_filled_amount_exact_in(
        &self,
        amount_in: u64,
        total_out_amount: u64,
        swap_for_y: bool,
    ) -> Result<SwapAmountFromInput> {
        let total_amount_in: u128 =
            Bin::get_amount_in(self.price, total_out_amount, swap_for_y, Rounding::Up)?;

        if u128::from(amount_in) >= total_amount_in {
            let total_amount_in = total_amount_in as u64;
            return Ok(SwapAmountFromInput {
                amount_in: total_amount_in,
                amount_left: amount_in - total_amount_in,
                out_amount: total_out_amount,
            });
        }

        Ok(SwapAmountFromInput {
            amount_in,
            amount_left: 0,
            out_amount: Bin::get_amount_out(amount_in, self.price, swap_for_y)?,
        })
    }
}

/// A `swap2` or `swap_with_price_impact2` to quote. The mint data is the raw
/// account data, for Token-2022 transfer fees.
pub struct QuoteExactInParams<'a> {
    pub pool_address: Pubkey,
    pub pool: &'a LbPair,
    /// Bin arrays by address.
    pub bin_arrays: &'a HashMap<Pubkey, BinArray>,
    pub bitmap_extension: Option<&'a BinArrayBitmapExtension>,
    pub amount_in: u64,
    pub swap_for_y: bool,
    /// Whether the swap passes a host fee account.
    pub has_referral: bool,
    /// Matters only before activation, see `validate_swap_access`.
    pub swapper: Option<Pubkey>,
    pub clock: &'a Clock,
    pub input_mint_data: &'a [u8],
    pub output_mint_data: &'a [u8],
}

/// A `swap_exact_out2` to quote.
pub struct QuoteExactOutParams<'a> {
    pub pool_address: Pubkey,
    pub pool: &'a LbPair,
    /// Bin arrays by address.
    pub bin_arrays: &'a HashMap<Pubkey, BinArray>,
    pub bitmap_extension: Option<&'a BinArrayBitmapExtension>,
    /// What the swapper should receive, after the output mint's transfer fee.
    pub amount_out: u64,
    pub swap_for_y: bool,
    /// Whether the swap passes a host fee account.
    pub has_referral: bool,
    /// Matters only before activation, see `validate_swap_access`.
    pub swapper: Option<Pubkey>,
    pub clock: &'a Clock,
    pub input_mint_data: &'a [u8],
    pub output_mint_data: &'a [u8],
}

/// What the swap's `Swap3Evt` would report.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SwapQuote {
    /// What leaves the swapper's account.
    pub included_transfer_fee_amount_in: u64,
    /// What reaches the reserve, trading fee included.
    pub excluded_transfer_fee_amount_in: u64,
    /// What leaves the reserve for the swapper.
    pub included_transfer_fee_amount_out: u64,
    /// What the swapper receives.
    pub excluded_transfer_fee_amount_out: u64,
    /// The whole trading fee: `mm_fee`, `limit_order_fee`, `protocol_fee` and
    /// `host_fee` together.
    pub fee: u64,
    pub mm_fee: u64,
    pub limit_order_fee: u64,
    pub protocol_fee: u64,
    pub host_fee: u64,
    /// Fee rate of the last bin, in `FEE_DENOMINATOR` units.
    pub fee_bps: u128,
    pub fees_on_input: bool,
    pub fees_on_token_x: bool,
    pub start_bin_id: i32,
    pub end_bin_id: i32,
}

struct Swap<'a> {
    pool_address: Pubkey,
    pool: &'a LbPair,
    bin_arrays: &'a HashMap<Pubkey, BinArray>,
    bitmap_extension: Option<&'a BinArrayBitmapExtension>,
    swap_for_y: bool,
    has_referral: bool,
    swapper: Option<Pubkey>,
    clock: &'a Clock,
}

pub fn quote_exact_in(params: QuoteExactInParams) -> Result<SwapQuote> {
    let swap = Swap {
        pool_address: params.pool_address,
        pool: params.pool,
        bin_arrays: params.bin_arrays,
        bitmap_extension: params.bitmap_extension,
        swap_for_y: params.swap_for_y,
        has_referral: params.has_referral,
        swapper: params.swapper,
        clock: params.clock,
    };
    require!(params.amount_in > 0, LBError::InvalidInput);

    let amount_in = calculate_transfer_fee_excluded_amount(
        params.input_mint_data,
        params.clock.epoch,
        params.amount_in,
    )?
    .amount;
    let mut quote = swap.process(amount_in, None)?;
    finish_quote(&mut quote, params.output_mint_data, params.clock.epoch)?;

    quote.included_transfer_fee_amount_in = params.amount_in;
    Ok(quote)
}

/// `quote_exact_in` with the limit `swap_with_price_impact2` puts on the
/// average price, measured from `active_id` or else the current active bin.
pub fn quote_exact_in_with_price_impact(
    params: QuoteExactInParams,
    active_id: Option<i32>,
    max_price_impact_bps: u16,
) -> Result<SwapQuote> {
    let amount_in = params.amount_in;
    let swap_for_y = params.swap_for_y;
    let bin_step = params.pool.bin_step;
    let quote = quote_exact_in(params)?;

    let min_price = get_min_price_from_price_impact(
        active_id.unwrap_or(quote.start_bin_id),
        bin_step,
        max_price_impact_bps,
        swap_for_y,
    )?;
    require!(
        quote.excluded_transfer_fee_amount_out
            >= Bin::get_amount_out(amount_in, min_price, swap_for_y)?,
        LBError::ExceededAmountSlippageTolerance
    );

    Ok(quote)
}

/// The quote does not know the swap's `max_in_amount`: compare it with
/// `included_transfer_fee_amount_in`.
pub fn quote_exact_out(params: QuoteExactOutParams) -> Result<SwapQuote> {
    let swap = Swap {
        pool_address: params.pool_address,
        pool: params.pool,
        bin_arrays: params.bin_arrays,
        bitmap_extension: params.bitmap_extension,
        swap_for_y: params.swap_for_y,
        has_referral: params.has_referral,
        swapper: params.swapper,
        clock: params.clock,
    };
    let epoch = params.clock.epoch;

    let amount_out =
        calculate_transfer_fee_included_amount(params.output_mint_data, epoch, params.amount_out)?
            .amount;
    let max_amount_in =
        calculate_transfer_fee_excluded_amount(params.input_mint_data, epoch, u64::MAX)?.amount;

    let mut quote = swap.process(max_amount_in, Some(amount_out))?;
    finish_quote(&mut quote, params.output_mint_data, epoch)?;
    require!(
        quote.excluded_transfer_fee_amount_out == params.amount_out,
        LBError::NotExactAmountOut
    );

    quote.included_transfer_fee_amount_in = calculate_transfer_fee_included_amount(
        params.input_mint_data,
        epoch,
        quote.excluded_transfer_fee_amount_in,
    )?
    .amount;
    Ok(quote)
}

fn finish_quote(quote: &mut SwapQuote, output_mint_data: &[u8], epoch: u64) -> Result<()> {
    quote.excluded_transfer_fee_amount_out = calculate_transfer_fee_excluded_amount(
        output_mint_data,
        epoch,
        quote.included_transfer_fee_amount_out,
    )?
    .amount;
    require!(
        quote.excluded_transfer_fee_amount_out > 0,
        LBError::InsufficientOutAmount
    );
    Ok(())
}

impl Swap<'_> {
    /// Walks the bins until `amount_in` is used up or `amount_out` is reached.
    /// The quote it returns has no transfer fees yet.
    fn process(&self, amount_in: u64, amount_out: Option<u64>) -> Result<SwapQuote> {
        validate_swap_access(self.pool, self.clock, self.swapper)?;
        if let Some(extension) = self.bitmap_extension {
            require_keys_eq!(
                extension.lb_pair,
                self.pool_address,
                ErrorCode::ConstraintHasOne
            );
        }

        let mut lb_pair = *self.pool;
        lb_pair.update_references(self.clock.unix_timestamp)?;
        let is_support_limit_order = lb_pair.is_support_limit_order()?;
        let fee_mode = FeeMode::get_fee_mode(
            lb_pair.parameters.collect_fee_mode,
            self.swap_for_y,
            self.has_referral,
        )?;

        let mut quote = SwapQuote {
            fees_on_input: fee_mode.fees_on_input,
            fees_on_token_x: fee_mode.fees_on_token_x,
            start_bin_id: lb_pair.active_id,
            ..SwapQuote::default()
        };
        let mut amount_left = amount_in;

        'bin_arrays: while amount_left > 0 {
            lb_pair.next_bin_array_index_with_liquidity(self.swap_for_y, self.bitmap_extension)?;
            let bin_array = self.load_bin_array(lb_pair.active_id)?;

            while amount_left > 0 && bin_array.is_bin_id_within_range(lb_pair.active_id).is_ok() {
                let bin = bin_array.get_bin(lb_pair.active_id)?;

                if bin.get_max_amount_out(self.swap_for_y, is_support_limit_order)? != 0 {
                    lb_pair.update_volatility_accumulator()?;

                    let result = match amount_out {
                        Some(amount_out) => bin.get_swap_result_exact_out(
                            amount_left,
                            &fee_mode,
                            self.swap_for_y,
                            &lb_pair,
                            amount_out - quote.included_transfer_fee_amount_out,
                            is_support_limit_order,
                        )?,
                        None => bin.get_swap_result_exact_in(
                            amount_left,
                            &fee_mode,
                            self.swap_for_y,
                            &lb_pair,
                            is_support_limit_order,
                        )?,
                    };

                    if result.included_fee_amount_in > 0 {
                        quote.add(&result)?;
                        amount_left -= result.included_fee_amount_in;
                    }
                    if result.is_exact_out_amount {
                        break 'bin_arrays;
                    }
                }

                if amount_left > 0 {
                    lb_pair.advance_active_bin(self.swap_for_y)?;
                }
            }
        }

        quote.fee_bps = lb_pair.get_total_fee()?;
        quote.end_bin_id = lb_pair.active_id;
        Ok(quote)
    }

    fn load_bin_array(&self, bin_id: i32) -> Result<&BinArray> {
        let index = BinArray::bin_id_to_bin_array_index(bin_id)?;
        let address = derive_bin_array_pda(self.pool_address, index.into());
        let bin_array = self
            .bin_arrays
            .get(&address)
            .ok_or(ErrorCode::AccountNotEnoughKeys)?;
        require_keys_eq!(
            bin_array.lb_pair,
            self.pool_address,
            LBError::InvalidBinArray
        );
        Ok(bin_array)
    }
}

impl SwapQuote {
    fn add(&mut self, step: &SwapStepResult) -> Result<()> {
        let add = |total: &mut u64, amount: u64| -> Result<()> {
            *total = total.checked_add(amount).ok_or(LBError::MathOverflow)?;
            Ok(())
        };
        add(
            &mut self.excluded_transfer_fee_amount_in,
            step.included_fee_amount_in,
        )?;
        add(
            &mut self.included_transfer_fee_amount_out,
            step.excluded_fee_out_amount,
        )?;
        add(&mut self.mm_fee, step.mm_fee)?;
        add(&mut self.limit_order_fee, step.limit_order_fee)?;
        add(&mut self.protocol_fee, step.protocol_fee)?;
        add(&mut self.host_fee, step.host_fee)?;
        for fee in [
            step.mm_fee,
            step.limit_order_fee,
            step.protocol_fee,
            step.host_fee,
        ] {
            add(&mut self.fee, fee)?;
        }
        Ok(())
    }
}

/// The addresses of up to `take_count` bin arrays with liquidity, in the order a
/// swap crosses them, starting from the active bin. Pass them as the swap's
/// remaining accounts.
pub fn get_bin_array_pubkeys_for_swap(
    pool_address: Pubkey,
    pool: &LbPair,
    bitmap_extension: Option<&BinArrayBitmapExtension>,
    swap_for_y: bool,
    take_count: usize,
) -> Result<Vec<Pubkey>> {
    let mut lb_pair = *pool;
    let mut addresses = Vec::with_capacity(take_count);

    while addresses.len() < take_count {
        if let Err(error) =
            lb_pair.next_bin_array_index_with_liquidity(swap_for_y, bitmap_extension)
        {
            // There is nothing further, unless nothing was found at all.
            if addresses.is_empty() {
                return Err(error);
            }
            break;
        }

        let index = BinArray::bin_id_to_bin_array_index(lb_pair.active_id)?;
        addresses.push(derive_bin_array_pda(pool_address, index.into()));

        let (lower_bin_id, upper_bin_id) = BinArray::get_bin_array_lower_upper_bin_id(index)?;
        lb_pair.active_id = if swap_for_y {
            lower_bin_id - 1
        } else {
            upper_bin_id + 1
        };
    }

    Ok(addresses)
}
