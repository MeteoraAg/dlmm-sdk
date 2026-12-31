use crate::*;
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use instructions::*;

#[derive(Debug, Parser)]
pub struct SwapExactInParams {
    /// Address of the liquidity pair.
    pub lb_pair: Pubkey,
    /// Amount of token to be sell.
    pub amount_in: u64,
    /// Buy direction. true = buy token Y, false = buy token X.
    #[clap(long)]
    pub swap_for_y: bool,
    /// Slippage tolerance in basis points.
    #[clap(long, default_value_t = 100, value_parser = value_parser!(u16).range(0..=10_000))]
    pub slippage_bps: u16,
}

pub async fn execute_swap<C: Deref<Target = impl Signer> + Clone>(
    params: SwapExactInParams,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<()> {
    let SwapExactInParams {
        amount_in,
        lb_pair,
        swap_for_y,
        slippage_bps,
    } = params;

    let rpc_client = program.rpc();

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let [token_x_program, token_y_program] = lb_pair_state.get_token_programs()?;

    let (user_token_in, user_token_out) = if swap_for_y {
        (
            get_associated_token_address_with_program_id(
                &program.payer(),
                &lb_pair_state.token_x_mint,
                &token_x_program,
            ),
            get_associated_token_address_with_program_id(
                &program.payer(),
                &lb_pair_state.token_y_mint,
                &token_y_program,
            ),
        )
    } else {
        (
            get_associated_token_address_with_program_id(
                &program.payer(),
                &lb_pair_state.token_y_mint,
                &token_y_program,
            ),
            get_associated_token_address_with_program_id(
                &program.payer(),
                &lb_pair_state.token_x_mint,
                &token_x_program,
            ),
        )
    };

    let bitmap_extension_key = derive_bin_array_bitmap_extension(lb_pair);

    let bitmap_extension = rpc_client
        .get_account_and_deserialize(&bitmap_extension_key, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await
        .ok();

    let bin_arrays_for_swap = get_bin_array_pubkeys_for_swap(
        lb_pair,
        &lb_pair_state,
        bitmap_extension.as_ref(),
        swap_for_y,
        3,
    )?;

    let SwapQuoteAccounts {
        lb_pair_state,
        clock,
        mint_x_account,
        mint_y_account,
        bin_arrays,
        bin_array_keys,
    } = fetch_quote_required_accounts(&rpc_client, lb_pair, &lb_pair_state, bin_arrays_for_swap)
        .await?;

    let (input_mint_account, output_mint_account) = if swap_for_y {
        (&mint_x_account, &mint_y_account)
    } else {
        (&mint_y_account, &mint_x_account)
    };

    let quote = quote_exact_in(QuoteExactInParams {
        pool_address: lb_pair,
        pool: &lb_pair_state,
        bin_arrays: &bin_arrays,
        bitmap_extension: bitmap_extension.as_ref(),
        amount_in,
        swap_for_y,
        has_referral: false,
        swapper: None,
        clock: &clock,
        input_mint_data: &input_mint_account.data,
        output_mint_data: &output_mint_account.data,
    })?;

    let event_authority = derive_event_authority_pda();

    let main_accounts = dlmm::client::accounts::Swap2 {
        lb_pair,
        bin_array_bitmap_extension: bitmap_extension
            .map(|_| bitmap_extension_key)
            .or(Some(dlmm::ID)),
        reserve_x: lb_pair_state.reserve_x,
        reserve_y: lb_pair_state.reserve_y,
        token_x_mint: lb_pair_state.token_x_mint,
        token_y_mint: lb_pair_state.token_y_mint,
        token_x_program,
        token_y_program,
        user: program.payer(),
        user_token_in,
        user_token_out,
        oracle: lb_pair_state.oracle,
        host_fee_in: Some(dlmm::ID),
        event_authority,
        program: dlmm::ID,
        memo_program: anchor_spl::memo::ID,
    }
    .to_account_metas(None);

    let (transfer_x, transfer_y) = swap_transfers(
        lb_pair,
        &lb_pair_state,
        swap_for_y,
        program.payer(),
        (user_token_in, amount_in),
        (user_token_out, quote.included_transfer_fee_amount_out),
    );
    let (remaining_accounts_info, mut remaining_accounts) =
        fetch_pair_transfer_hooks(&rpc_client, &lb_pair_state, transfer_x, transfer_y).await?;

    remaining_accounts.extend(
        bin_array_keys
            .into_iter()
            .map(|key| AccountMeta::new(key, false)),
    );

    let min_amount_out =
        min_amount_out_with_slippage(quote.excluded_transfer_fee_amount_out, slippage_bps);

    let data = dlmm::client::args::Swap2 {
        amount_in,
        min_amount_out,
        remaining_accounts_info,
    }
    .data();

    let accounts = [main_accounts.to_vec(), remaining_accounts].concat();

    let swap_ix = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let compute_budget_ix = ComputeBudgetInstruction::set_compute_unit_limit(1_400_000);

    let request_builder = program.request();
    let signature = request_builder
        .instruction(compute_budget_ix)
        .instruction(swap_ix)
        .send_transaction(transaction_config)
        .await;

    println!("Swap. Signature: {:#?}", signature);

    signature?;

    Ok(())
}
