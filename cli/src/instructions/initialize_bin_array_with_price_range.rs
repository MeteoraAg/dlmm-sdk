use crate::*;
use instructions::*;

#[derive(Debug, Parser)]
pub struct InitBinArrayWithPriceRangeParams {
    /// Address of the liquidity pair.
    pub lb_pair: Pubkey,
    /// Lower bound of the price.
    pub lower_price: f64,
    /// Upper bound of the price.
    pub upper_price: f64,
}

pub async fn execute_initialize_bin_array_with_price_range<
    C: Deref<Target = impl Signer> + Clone,
>(
    params: InitBinArrayWithPriceRangeParams,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<Vec<Pubkey>> {
    let InitBinArrayWithPriceRangeParams {
        lb_pair,
        lower_price,
        upper_price,
    } = params;

    let rpc_client = program.rpc();
    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let [decimals_x, decimals_y] = fetch_pair_decimals(&rpc_client, &lb_pair_state).await?;

    let lower_bin_id = get_id_from_price(
        lb_pair_state.bin_step,
        &price_per_token_to_per_lamport(lower_price, decimals_x, decimals_y)
            .context("lower price overflow")?,
        Rounding::Down,
    )
    .context("get_id_from_price overflow")?;

    let upper_bin_id = get_id_from_price(
        lb_pair_state.bin_step,
        &price_per_token_to_per_lamport(upper_price, decimals_x, decimals_y)
            .context("upper price overflow")?,
        Rounding::Up,
    )
    .context("get_id_from_price overflow")?;

    let params = InitBinArrayWithBinRangeParams {
        lb_pair,
        lower_bin_id,
        upper_bin_id,
    };

    execute_initialize_bin_array_with_bin_range(params, program, transaction_config).await
}
