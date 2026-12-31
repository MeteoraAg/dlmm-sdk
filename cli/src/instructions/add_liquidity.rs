use crate::*;
use instructions::*;

#[derive(Debug, Parser)]
pub struct AddLiquidityParams {
    /// Address of the liquidity pair.
    pub lb_pair: Pubkey,
    /// Position for the deposit.
    pub position: Pubkey,
    /// Amount of token X to be deposited.
    pub amount_x: u64,
    /// Amount of token Y to be deposited.
    pub amount_y: u64,
    /// Liquidity distribution to the bins. "<BIN_ID,DIST_X,DIST_Y, BIN_ID,DIST_X,DIST_Y, ...>" where
    /// BIN_ID = Id of the bin to deposit into.
    /// DIST_X = Percentage of amount_x to be deposited to the bins. Must not > 1.0
    /// DIST_Y = Percentage of amount_y to be deposited to the bins. Must not > 1.0
    /// The DIST_X values must add up to 1.0, and so must the DIST_Y values.
    /// For example: --bin-liquidity-distribution "5554,0.0,0.25 5555,0.75,0.75 5556,0.25,0.0"
    #[clap(long, value_parser = parse_bin_liquidity_distribution, value_delimiter = ' ', allow_hyphen_values = true)]
    pub bin_liquidity_distribution: Vec<(i32, f64, f64)>,
}

pub async fn execute_add_liquidity<C: Deref<Target = impl Signer> + Clone>(
    params: AddLiquidityParams,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<()> {
    let AddLiquidityParams {
        lb_pair,
        position,
        amount_x,
        amount_y,
        mut bin_liquidity_distribution,
    } = params;

    // Sort by bin id
    bin_liquidity_distribution.sort_by_key(|a| a.0);

    let rpc_client = program.rpc();

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let [token_x_program, token_y_program] = lb_pair_state.get_token_programs()?;

    let bin_liquidity_distribution = bin_liquidity_distribution
        .into_iter()
        .map(|(bin_id, dist_x, dist_y)| BinLiquidityDistribution {
            bin_id,
            distribution_x: fraction_to_bps(dist_x),
            distribution_y: fraction_to_bps(dist_y),
        })
        .collect::<Vec<_>>();

    let position_state: PositionV2 = rpc_client
        .get_account_and_deserialize(&position, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let min_bin_id = bin_liquidity_distribution
        .first()
        .map(|bld| bld.bin_id)
        .context("No bin liquidity distribution provided")?;

    let max_bin_id = bin_liquidity_distribution
        .last()
        .map(|bld| bld.bin_id)
        .context("No bin liquidity distribution provided")?;

    let bin_arrays_account_meta =
        position_state.get_bin_array_accounts_meta_coverage_by_chunk(min_bin_id, max_bin_id)?;

    let [user_token_x, user_token_y] =
        get_or_create_pair_atas(program, transaction_config, &lb_pair_state, program.payer())
            .await?;

    let bin_array_bitmap_extension = derive_bin_array_bitmap_extension(lb_pair);

    let bin_array_bitmap_extension = rpc_client
        .get_account(&bin_array_bitmap_extension)
        .await
        .ok()
        .filter(|account| account.owner == dlmm::ID)
        .map(|_| bin_array_bitmap_extension)
        .or(Some(dlmm::ID));

    let event_authority = derive_event_authority_pda();

    let main_accounts = dlmm::client::accounts::AddLiquidity2 {
        lb_pair,
        bin_array_bitmap_extension,
        position,
        reserve_x: lb_pair_state.reserve_x,
        reserve_y: lb_pair_state.reserve_y,
        token_x_mint: lb_pair_state.token_x_mint,
        token_y_mint: lb_pair_state.token_y_mint,
        sender: program.payer(),
        user_token_x,
        user_token_y,
        token_x_program,
        token_y_program,
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let (remaining_accounts_info, mut remaining_accounts) = fetch_pair_transfer_hooks(
        &rpc_client,
        &lb_pair_state,
        TransferHookContext {
            source: user_token_x,
            destination: lb_pair_state.reserve_x,
            authority: program.payer(),
            amount: amount_x,
        },
        TransferHookContext {
            source: user_token_y,
            destination: lb_pair_state.reserve_y,
            authority: program.payer(),
            amount: amount_y,
        },
    )
    .await?;

    remaining_accounts.extend(bin_arrays_account_meta);

    let data = dlmm::client::args::AddLiquidity2 {
        liquidity_parameter: LiquidityParameter {
            amount_x,
            amount_y,
            bin_liquidity_dist: bin_liquidity_distribution,
        },
        remaining_accounts_info,
    }
    .data();

    let accounts = [main_accounts.to_vec(), remaining_accounts].concat();

    let add_liquidity_ix = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let compute_budget_ix = ComputeBudgetInstruction::set_compute_unit_limit(1_400_000);

    let request_builder = program.request();
    let signature = request_builder
        .instruction(compute_budget_ix)
        .instruction(add_liquidity_ix)
        .send_transaction(transaction_config)
        .await;

    println!("Add Liquidity. Signature: {:#?}", signature);

    signature?;

    Ok(())
}
