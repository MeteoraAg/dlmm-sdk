use anchor_lang::prelude::*;

pub mod instructions;

use instructions::*;

declare_id!("CpiExampLe111111111111111111111111111111111");

declare_program!(dlmm);

use dlmm::types::{
    AddLiquiditySingleSidePreciseParameter2, BinLiquidityReduction, CustomizableParams,
    InitializeLbPair2Params, LiquidityParameter, LiquidityParameterByStrategy,
    LiquidityParameterByWeight, PlaceLimitOrderParams, RebalanceLiquidityParams,
    RemainingAccountsInfo,
};

#[program]
pub mod cpi_example {
    use super::*;

    /// Creates a pool for two mints with the bin step and fees of a preset parameter.
    pub fn initialize_lb_pair2(
        ctx: Context<InitializeLbPair2>,
        params: InitializeLbPair2Params,
    ) -> Result<()> {
        instructions::initialize_lb_pair2(ctx, params)
    }

    /// Creates the pool of two mints with fees and activation that its creator chooses.
    pub fn initialize_customizable_permissionless_lb_pair2(
        ctx: Context<InitializeCustomizablePermissionlessLbPair2>,
        params: CustomizableParams,
    ) -> Result<()> {
        instructions::initialize_customizable_permissionless_lb_pair2(ctx, params)
    }

    /// Creates the bin array of an index, which holds the liquidity of its bins.
    pub fn initialize_bin_array(ctx: Context<InitializeBinArray>, index: i64) -> Result<()> {
        instructions::initialize_bin_array(ctx, index)
    }

    /// Creates the account that tracks the bin arrays outside the pool's own bitmap.
    pub fn initialize_bin_array_bitmap_extension(
        ctx: Context<InitializeBinArrayBitmapExtension>,
    ) -> Result<()> {
        instructions::initialize_bin_array_bitmap_extension(ctx)
    }

    /// Makes the pool's oracle hold more observations. The funder pays the rent.
    pub fn increase_oracle_length(
        ctx: Context<IncreaseOracleLength>,
        length_to_add: u64,
    ) -> Result<()> {
        instructions::increase_oracle_length(ctx, length_to_add)
    }

    /// Moves the price of a pool to another bin when there is no liquidity in between.
    pub fn go_to_a_bin(ctx: Context<GoToABin>, bin_id: i32) -> Result<()> {
        instructions::go_to_a_bin(ctx, bin_id)
    }

    /// Enables or disables a pool, for the creator of a pool that allows it.
    pub fn set_pair_status_permissionless(
        ctx: Context<SetPairStatusPermissionless>,
        status: u8,
    ) -> Result<()> {
        instructions::set_pair_status_permissionless(ctx, status)
    }

    /// Swaps an exact amount in and returns the amount received.
    pub fn swap2<'info>(
        ctx: Context<'info, Swap2<'info>>,
        amount_in: u64,
        min_amount_out: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<u64> {
        instructions::swap2(ctx, amount_in, min_amount_out, remaining_accounts_info)
    }

    /// Swaps for an exact amount out and returns the amount received.
    pub fn swap_exact_out2<'info>(
        ctx: Context<'info, SwapExactOut2<'info>>,
        max_in_amount: u64,
        out_amount: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<u64> {
        instructions::swap_exact_out2(ctx, max_in_amount, out_amount, remaining_accounts_info)
    }

    /// Swaps an exact amount in within a price impact limit and returns the amount received.
    pub fn swap_with_price_impact2<'info>(
        ctx: Context<'info, SwapWithPriceImpact2<'info>>,
        amount_in: u64,
        active_id: Option<i32>,
        max_price_impact_bps: u16,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<u64> {
        instructions::swap_with_price_impact2(
            ctx,
            amount_in,
            active_id,
            max_price_impact_bps,
            remaining_accounts_info,
        )
    }

    /// Creates an empty position at a new address.
    pub fn initialize_position2(
        ctx: Context<InitializePosition2>,
        lower_bin_id: i32,
        width: i32,
    ) -> Result<()> {
        instructions::initialize_position2(ctx, lower_bin_id, width)
    }

    /// Creates an empty position at an address derived from a base key.
    pub fn initialize_position_pda(
        ctx: Context<InitializePositionPda>,
        lower_bin_id: i32,
        width: i32,
    ) -> Result<()> {
        instructions::initialize_position_pda(ctx, lower_bin_id, width)
    }

    /// Opens a position for another wallet before activation. Any wallet can be its operator.
    pub fn initialize_position_by_operator(
        ctx: Context<InitializePositionByOperator>,
        lower_bin_id: i32,
        width: i32,
        fee_owner: Pubkey,
        lock_release_point: u64,
    ) -> Result<()> {
        instructions::initialize_position_by_operator(
            ctx,
            lower_bin_id,
            width,
            fee_owner,
            lock_release_point,
        )
    }

    /// Adds bins to one side of a position.
    pub fn increase_position_length(
        ctx: Context<IncreasePositionLength>,
        length_to_add: u16,
        side: u8,
    ) -> Result<()> {
        instructions::increase_position_length(ctx, length_to_add, side)
    }

    /// Extends a position upwards to at least the given bin.
    pub fn increase_position_length2(
        ctx: Context<IncreasePositionLength2>,
        minimum_upper_bin_id: i32,
    ) -> Result<()> {
        instructions::increase_position_length2(ctx, minimum_upper_bin_id)
    }

    /// Removes empty bins from one side of a position.
    pub fn decrease_position_length(
        ctx: Context<DecreasePositionLength>,
        length_to_remove: u16,
        side: u8,
    ) -> Result<()> {
        instructions::decrease_position_length(ctx, length_to_remove, side)
    }

    /// Lets a wallet the owner picks manage the position. It is not an operator of DLMM.
    pub fn update_position_operator(
        ctx: Context<UpdatePositionOperator>,
        operator: Pubkey,
    ) -> Result<()> {
        instructions::update_position_operator(ctx, operator)
    }

    /// Chooses what anyone can do with the position, such as claiming its fees to the owner.
    pub fn set_permissionless_operation_bits(
        ctx: Context<SetPermissionlessOperationBits>,
        bits: u8,
    ) -> Result<()> {
        instructions::set_permissionless_operation_bits(ctx, bits)
    }

    /// Closes an empty position and returns its rent.
    pub fn close_position2(ctx: Context<ClosePosition2>) -> Result<()> {
        instructions::close_position2(ctx)
    }

    /// Closes a position if it is empty, and does nothing otherwise.
    pub fn close_position_if_empty(ctx: Context<ClosePositionIfEmpty>) -> Result<()> {
        instructions::close_position_if_empty(ctx)
    }

    /// Adds liquidity with a distribution of each token over the bins.
    pub fn add_liquidity2<'info>(
        ctx: Context<'info, AddLiquidity2<'info>>,
        liquidity_parameter: LiquidityParameter,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity2(ctx, liquidity_parameter, remaining_accounts_info)
    }

    /// Adds liquidity in the shape of a strategy.
    pub fn add_liquidity_by_strategy2<'info>(
        ctx: Context<'info, AddLiquidityByStrategy2<'info>>,
        liquidity_parameter: LiquidityParameterByStrategy,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity_by_strategy2(ctx, liquidity_parameter, remaining_accounts_info)
    }

    /// Adds liquidity by a weight per bin.
    pub fn add_liquidity_by_weight2<'info>(
        ctx: Context<'info, AddLiquidityByWeight2<'info>>,
        liquidity_parameter: LiquidityParameterByWeight,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity_by_weight2(ctx, liquidity_parameter, remaining_accounts_info)
    }

    /// Adds one token with an exact amount per bin.
    pub fn add_liquidity_one_side_precise2<'info>(
        ctx: Context<'info, AddLiquidityOneSidePrecise2<'info>>,
        liquidity_parameter: AddLiquiditySingleSidePreciseParameter2,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity_one_side_precise2(
            ctx,
            liquidity_parameter,
            remaining_accounts_info,
        )
    }

    /// Removes a share of the liquidity of the bins listed.
    pub fn remove_liquidity2<'info>(
        ctx: Context<'info, RemoveLiquidity2<'info>>,
        bin_liquidity_removal: Vec<BinLiquidityReduction>,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::remove_liquidity2(ctx, bin_liquidity_removal, remaining_accounts_info)
    }

    /// Removes a share of the liquidity of every bin in a range.
    pub fn remove_liquidity_by_range2<'info>(
        ctx: Context<'info, RemoveLiquidityByRange2<'info>>,
        from_bin_id: i32,
        to_bin_id: i32,
        bps_to_remove: u16,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::remove_liquidity_by_range2(
            ctx,
            from_bin_id,
            to_bin_id,
            bps_to_remove,
            remaining_accounts_info,
        )
    }

    /// Removes, claims and adds liquidity in one call, and resizes the position to fit.
    pub fn rebalance_liquidity<'info>(
        ctx: Context<'info, RebalanceLiquidity<'info>>,
        params: RebalanceLiquidityParams,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::rebalance_liquidity(ctx, params, remaining_accounts_info)
    }

    /// Books the fees and rewards a position has earned so far.
    pub fn update_fees_and_reward2<'info>(
        ctx: Context<'info, UpdateFeesAndReward2<'info>>,
        min_bin_id: i32,
        max_bin_id: i32,
    ) -> Result<()> {
        instructions::update_fees_and_reward2(ctx, min_bin_id, max_bin_id)
    }

    /// Claims the position's swap fees.
    pub fn claim_fee2<'info>(
        ctx: Context<'info, ClaimFee2<'info>>,
        min_bin_id: i32,
        max_bin_id: i32,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::claim_fee2(ctx, min_bin_id, max_bin_id, remaining_accounts_info)
    }

    /// Claims one reward of the position, on a pool that has rewards.
    pub fn claim_reward2<'info>(
        ctx: Context<'info, ClaimReward2<'info>>,
        reward_index: u64,
        min_bin_id: i32,
        max_bin_id: i32,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::claim_reward2(
            ctx,
            reward_index,
            min_bin_id,
            max_bin_id,
            remaining_accounts_info,
        )
    }

    /// Returns to the funder the reward emitted while no liquidity was active.
    pub fn withdraw_ineligible_reward<'info>(
        ctx: Context<'info, WithdrawIneligibleReward<'info>>,
        reward_index: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::withdraw_ineligible_reward(ctx, reward_index, remaining_accounts_info)
    }

    /// Places a limit order over one or more bins.
    pub fn place_limit_order<'info>(
        ctx: Context<'info, PlaceLimitOrder<'info>>,
        params: PlaceLimitOrderParams,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::place_limit_order(ctx, params, remaining_accounts_info)
    }

    /// Cancels bins of a limit order and returns what they hold, filled or not.
    pub fn cancel_limit_order<'info>(
        ctx: Context<'info, CancelLimitOrder<'info>>,
        bins: Vec<i32>,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::cancel_limit_order(ctx, bins, remaining_accounts_info)
    }

    /// Closes a limit order with nothing left, and does nothing otherwise.
    pub fn close_limit_order_if_empty(ctx: Context<CloseLimitOrderIfEmpty>) -> Result<()> {
        instructions::close_limit_order_if_empty(ctx)
    }
}
