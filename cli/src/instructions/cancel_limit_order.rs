use std::collections::BTreeSet;

use anchor_spl::associated_token::get_associated_token_address_with_program_id;

use crate::*;

#[derive(Debug, Parser)]
pub struct CancelLimitOrderParams {
    /// Address of the lb pair
    #[clap(long)]
    pub lb_pair: Pubkey,
    /// Address of the limit order account
    #[clap(long)]
    pub limit_order: Pubkey,
    /// Bin IDs to cancel
    #[clap(long, num_args = 1.., allow_negative_numbers = true)]
    pub bins: Vec<i32>,
}

pub async fn execute_cancel_limit_order<C: Deref<Target = impl Signer> + Clone>(
    params: CancelLimitOrderParams,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<()> {
    let CancelLimitOrderParams {
        lb_pair,
        limit_order,
        mut bins,
    } = params;

    bins.sort_unstable();

    let rpc_client = program.rpc();
    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let [token_x_program, token_y_program] = lb_pair_state.get_token_programs()?;

    let owner_token_x = get_associated_token_address_with_program_id(
        &program.payer(),
        &lb_pair_state.token_x_mint,
        &token_x_program,
    );

    let owner_token_y = get_associated_token_address_with_program_id(
        &program.payer(),
        &lb_pair_state.token_y_mint,
        &token_y_program,
    );

    let bitmap_extension_key = derive_bin_array_bitmap_extension(lb_pair);
    let bin_array_bitmap_extension = rpc_client
        .get_account(&bitmap_extension_key)
        .await
        .ok()
        .filter(|account| account.owner == dlmm::ID)
        .map(|_| bitmap_extension_key)
        .or(Some(dlmm::ID));

    let event_authority = derive_event_authority_pda();

    let main_accounts = dlmm::client::accounts::CancelLimitOrder {
        lb_pair,
        bin_array_bitmap_extension,
        reserve_x: lb_pair_state.reserve_x,
        reserve_y: lb_pair_state.reserve_y,
        token_x_mint: lb_pair_state.token_x_mint,
        token_y_mint: lb_pair_state.token_y_mint,
        limit_order,
        owner_token_x,
        owner_token_y,
        owner: program.payer(),
        token_x_program,
        token_y_program,
        memo_program: anchor_spl::memo::ID,
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let limit_order_data = rpc_client.get_account(&limit_order).await?.data;
    let (_, order_bins) = LimitOrder::split_data(&limit_order_data)?;
    let order_bin_array_keys = order_bins
        .iter()
        .map(|bin| {
            let index = BinArray::bin_id_to_bin_array_index(bin.bin_id)?;
            Ok(derive_bin_array_pda(lb_pair, index.into()))
        })
        .collect::<Result<BTreeSet<_>>>()?
        .into_iter()
        .collect::<Vec<_>>();
    let order = ParsedLimitOrder::parse(
        &limit_order_data,
        &fetch_bin_arrays(&rpc_client, &order_bin_array_keys).await?,
        lb_pair_state.parameters.collect_fee_mode,
    )?;

    let mut amount_x = 0;
    let mut amount_y = 0;
    for bin in order.bins.iter().filter(|bin| bins.contains(&bin.bin_id)) {
        amount_x += bin.withdrawable_x()?;
        amount_y += bin.withdrawable_y()?;
    }

    let (remaining_accounts_info, mut remaining_accounts) = fetch_pair_transfer_hooks(
        &rpc_client,
        &lb_pair_state,
        transfer_from_pool(lb_pair, lb_pair_state.reserve_x, owner_token_x, amount_x),
        transfer_from_pool(lb_pair, lb_pair_state.reserve_y, owner_token_y, amount_y),
    )
    .await?;

    let bin_array_indexes: BTreeSet<i64> = bins
        .iter()
        .map(|id| BinArray::bin_id_to_bin_array_index(*id).map(|idx| idx as i64))
        .collect::<std::result::Result<_, _>>()?;

    remaining_accounts.extend(bin_array_indexes.iter().map(|&idx| {
        let bin_array = derive_bin_array_pda(lb_pair, idx);
        AccountMeta::new(bin_array, false)
    }));

    let data = dlmm::client::args::CancelLimitOrder {
        bins,
        remaining_accounts_info,
    }
    .data();

    let accounts = [main_accounts.to_vec(), remaining_accounts].concat();

    let cancel_limit_order_ix = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let request_builder = program.request();
    let signature = request_builder
        .instruction(cancel_limit_order_ix)
        .send_transaction(transaction_config)
        .await;

    println!("Cancel limit order. Signature: {signature:#?}");

    signature?;

    Ok(())
}
