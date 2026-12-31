use crate::instructions::{set_pair_status_permissionless::SetPairStatusPermissionlessParams, *};
use anchor_client::Cluster;
use clap::*;

#[derive(Parser, Debug)]
pub struct ConfigOverride {
    /// Cluster to use: mainnet, testnet, devnet, localnet or an RPC URL.
    #[clap(global = true, long = "provider.cluster", default_value_t = Cluster::Mainnet)]
    pub cluster: Cluster,
    /// Path of the keypair that signs and pays.
    #[clap(
        global = true,
        long = "provider.wallet",
        default_value_t = String::from(shellexpand::tilde("~/.config/solana/id.json"))
    )]
    pub wallet: String,
    /// Compute unit price in micro-lamports.
    #[clap(global = true, long = "priority-fee", default_value_t = 0)]
    pub priority_fee: u64,
}

pub fn parse_bin_liquidity_removal(src: &str) -> Result<(i32, f64), Error> {
    let mut parsed_str: Vec<&str> = src.split(',').collect();

    let bps_to_remove = parsed_str
        .pop()
        .and_then(|s| s.parse::<f64>().ok())
        .ok_or_else(|| clap::error::Error::new(error::ErrorKind::InvalidValue))?;

    let bin_id = parsed_str
        .pop()
        .and_then(|s| s.parse::<i32>().ok())
        .ok_or_else(|| clap::error::Error::new(error::ErrorKind::InvalidValue))?;

    Ok((bin_id, bps_to_remove))
}

pub fn parse_bin_liquidity_distribution(src: &str) -> Result<(i32, f64, f64), Error> {
    let mut parsed_str: Vec<&str> = src.split(',').collect();

    let dist_y = parsed_str
        .pop()
        .and_then(|s| s.parse::<f64>().ok())
        .ok_or_else(|| clap::error::Error::new(error::ErrorKind::InvalidValue))?;

    let dist_x = parsed_str
        .pop()
        .and_then(|s| s.parse::<f64>().ok())
        .ok_or_else(|| clap::error::Error::new(error::ErrorKind::InvalidValue))?;

    let delta_id = parsed_str
        .pop()
        .and_then(|s| s.parse::<i32>().ok())
        .ok_or_else(|| clap::error::Error::new(error::ErrorKind::InvalidValue))?;

    Ok((delta_id, dist_x, dist_y))
}

pub fn parse_bin_limit_order(src: &str) -> Result<(i32, u64), Error> {
    let mut parsed_str: Vec<&str> = src.trim_start().split(',').collect();

    if parsed_str.len() != 2 {
        return Err(clap::error::Error::new(error::ErrorKind::InvalidValue));
    }

    let amount = parsed_str
        .pop()
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or_else(|| clap::error::Error::new(error::ErrorKind::InvalidValue))?;

    let bin_id = parsed_str
        .pop()
        .and_then(|s| s.parse::<i32>().ok())
        .ok_or_else(|| clap::error::Error::new(error::ErrorKind::InvalidValue))?;

    Ok((bin_id, amount))
}

/// Keeps clap from reading a `place-limit-order` bin with a negative id as a flag.
pub fn escape_negative_bins(args: impl Iterator<Item = String>) -> impl Iterator<Item = String> {
    let mut is_place_limit_order = false;

    args.map(move |arg| {
        is_place_limit_order |= arg == "place-limit-order";

        if is_place_limit_order && arg.starts_with('-') && parse_bin_limit_order(&arg).is_ok() {
            format!(" {arg}")
        } else {
            arg
        }
    })
}

#[derive(Debug, Clone, ValueEnum)]
pub enum SelectiveRounding {
    Up,
    Down,
    None,
}

#[derive(Parser, Debug)]
pub enum DLMMCommand {
    /// Create a pool from a preset parameter listed by list-all-bin-step.
    InitializePair2(InitLbPair2Params),
    /// Create a pool from a legacy preset parameter.
    InitializePair(InitLbPairParams),
    /// Initialize the bin array of a pool at an index.
    InitializeBinArray(InitBinArrayParams),
    /// Initialize the bin arrays of a pool that cover a price range.
    InitializeBinArrayWithPriceRange(InitBinArrayWithPriceRangeParams),
    /// Initialize the bin arrays of a pool that cover a range of bin ids.
    InitializeBinArrayWithBinRange(InitBinArrayWithBinRangeParams),
    /// Create a position that starts at a price.
    InitializePositionWithPriceRange(InitPositionWithPriceRangeParams),
    /// Create a position that starts at a bin id.
    InitializePosition(InitPositionParams),
    /// Deposit liquidity into a position.
    AddLiquidity(AddLiquidityParams),
    /// Withdraw liquidity from a position.
    RemoveLiquidity(RemoveLiquidityParams),
    /// Swap an exact amount of one token for the other.
    SwapExactIn(SwapExactInParams),
    /// Swap for an exact amount of the output token.
    SwapExactOut(SwapExactOutParams),
    /// Swap an exact amount with a limit on the price impact.
    SwapWithPriceImpact(SwapWithPriceImpactParams),
    /// Show a pool, its bins with liquidity and its fees.
    ShowPair(ShowPairParams),
    /// Show a position.
    ShowPosition(ShowPositionParams),
    /// Claim a reward of a position.
    ClaimReward(ClaimRewardParams),
    /// Close a position.
    ClosePosition(ClosePositionParams),
    /// Claim the swap fees of a position.
    ClaimFee(ClaimFeeParams),
    /// Add observation slots to the oracle of a pool, up to 320 in one call and 500 in total.
    IncreaseOracleLength(IncreaseOracleLengthParams),
    /// Show a preset parameter.
    ShowPresetParameter(ShowPresetAccountParams),
    /// List the preset parameters with their bin steps and base fees.
    ListAllBinStep,
    /// Create a customizable pool for an SPL Token pair. The wallet needs a balance of both tokens (SOL is wrapped).
    InitializeCustomizablePermissionlessLbPair(InitCustomizablePermissionlessLbPairParam),
    /// Create a customizable pool for a pair with SPL Token or Token 2022 mints. The wallet needs a balance of both tokens (SOL is wrapped).
    InitializeCustomizablePermissionlessLbPair2(InitCustomizablePermissionlessLbPair2Param),
    /// Seed a price range with token X, given in whole tokens, following a curve.
    SeedLiquidityByOperator(SeedLiquidityByOperatorParameters),
    /// Seed one bin with token X, given in whole tokens.
    SeedLiquiditySingleBinByOperator(SeedLiquiditySingleBinByOperatorParameters),
    /// Enable or disable a customizable pool as its creator.
    SetPairStatusPermissionless(SetPairStatusPermissionlessParams),
    /// List the positions of an owner in a pool.
    GetAllPositionsForAnOwner(GetAllPositionsParams),
    /// Move the active bin of a pool to a price, across bins without liquidity.
    SyncPrice(SyncPriceParams),
    /// Place a limit order on a pool.
    PlaceLimitOrder(PlaceLimitOrderCliParams),
    /// Cancel bins of a limit order.
    CancelLimitOrder(CancelLimitOrderParams),
    /// Close a limit order account that is empty.
    CloseLimitOrderIfEmpty(CloseLimitOrderIfEmptyParams),
    /// Set what anyone may do with a position that you own.
    SetPermissionlessOperationBits(SetPermissionlessOperationBitsParams),
    /// List the limit orders of an owner in a pool.
    GetLimitOrders(GetLimitOrdersParams),
    /// Set the activation point of a permissioned pool as its creator.
    SetActivationPoint(SetActivationPointParam),
    /// Set the pre-activation duration of a permissioned pool as its creator.
    SetPreActivationDuration(SetPreactivationDurationParam),
    /// Set the pre-activation swap address of a permissioned pool as its creator.
    SetPreActivationSwapAddress(SetPreactivationSwapAddressParam),
    /// Show the operator account of a wallet and its permissions.
    ShowOperatorAccount(ShowOperatorAccountParams),
    /// Initialize the bin array bitmap extension of a pool.
    InitializeBinArrayBitmapExtension(InitBinArrayBitmapExtensionParams),
    /// Withdraw the undistributed amount of an ended reward as its funder.
    WithdrawIneligibleReward(WithdrawIneligibleRewardParams),
    #[clap(flatten)]
    Admin(AdminCommand),
}

#[derive(Parser, Debug)]
#[clap(version, about, author)]
pub struct Cli {
    #[clap(flatten)]
    pub config_override: ConfigOverride,
    #[clap(subcommand)]
    pub command: DLMMCommand,
}

#[derive(Debug, Parser)]
pub enum AdminCommand {
    /// Create a permissioned pool as an operator with the initialize-permissioned-pool permission.
    InitializePermissionPair(InitPermissionLbPairParameters),
    /// Set the status of a pool as an operator with the set-pair-status permission.
    SetPairStatus(SetPairStatusParams),
    /// Withdraw from your positions in a price range and close them. Claim their rewards first.
    RemoveLiquidityByPriceRange(RemoveLiquidityByPriceRangeParameters),
    /// Create a preset parameter as an operator with the initialize-preset-parameter permission.
    InitializePresetParameter(InitPresetParameters),
    /// Close a preset parameter as an operator with the close-preset-parameter permission.
    ClosePresetParameter(ClosePresetAccountParams),
    /// Create a token badge as an operator with the initialize-token-badge permission.
    InitializeTokenBadge(InitializeTokenBadgeParams),
    /// Create an operator account, signed by the program admin.
    CreateOperatorAccount(CreateOperatorAccountParams),
    /// Close a claim protocol fee operator account of an earlier program version, signed by the program admin.
    CloseClaimProtocolFeeOperator(CloseClaimFeeOperatorParams),
    /// Update the base fee of a pool as an operator with the update-fee-parameters permission.
    UpdateBaseFee(UpdateBaseFeeParams),
    /// Update the dynamic fee of a customizable pool before pre-activation as an operator with the update-fee-parameters permission.
    UpdateDynamicFeeParameters(UpdateDynamicFeeParams),
    /// Change the funder of a reward as an operator with the update-reward-funder permission.
    UpdateRewardFunder(UpdateRewardFunderParams),
    /// Close an operator account, signed by the program admin or the operator.
    CloseOperatorAccount(CloseOperatorAccountParams),
    /// Close a token badge as an operator with the close-token-badge permission.
    CloseTokenBadge(CloseTokenBadgeParams),
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Pubkey;

    #[test]
    fn limit_order_bins_may_be_negative() {
        let lb_pair = Pubkey::default().to_string();
        let args = [
            "cli",
            "place-limit-order",
            "--lb-pair",
            &lb_pair,
            "--bins",
            "-5,100",
            "-10,200",
            "--is-ask-side",
            "--limit-order-keypair-path",
            "order.json",
        ];
        let cli = Cli::try_parse_from(escape_negative_bins(args.map(String::from).into_iter()));

        let DLMMCommand::PlaceLimitOrder(params) = cli.unwrap().command else {
            panic!("wrong command");
        };
        assert_eq!(params.bins, vec![(-5, 100), (-10, 200)]);
        assert!(params.is_ask_side);
    }
}
