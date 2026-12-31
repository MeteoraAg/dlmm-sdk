use std::collections::HashSet;

use crate::*;
use solana_rpc_client_api::config::{RpcAccountInfoConfig, RpcProgramAccountsConfig};

#[derive(Debug, Parser)]
pub struct GetLimitOrdersParams {
    /// Address of the lb pair
    #[clap(long)]
    pub lb_pair: Pubkey,
    /// Owner of the limit orders (defaults to payer if not specified)
    #[clap(long)]
    pub owner: Option<Pubkey>,
}

pub async fn execute_get_limit_orders<C: Deref<Target = impl Signer> + Clone>(
    params: GetLimitOrdersParams,
    program: &Program<C>,
) -> Result<()> {
    let GetLimitOrdersParams { lb_pair, owner } = params;
    let owner = owner.unwrap_or_else(|| program.payer());

    let rpc_client = program.rpc();

    // 1. Fetch limit order account infos
    let account_config = RpcAccountInfoConfig {
        encoding: Some(UiAccountEncoding::Base64),
        ..Default::default()
    };
    let config = RpcProgramAccountsConfig {
        filters: Some(limit_order_filter_by_owner_and_pair(owner, lb_pair)),
        account_config,
        ..Default::default()
    };

    let lo_accounts = fetch_program_accounts(&rpc_client, config).await?;

    if lo_accounts.is_empty() {
        println!(
            "No limit orders found for owner {} on pair {}",
            owner, lb_pair
        );
        return Ok(());
    }

    // 2. Decode bin IDs and derive bin array coverage
    let mut all_bin_array_indexes = HashSet::new();
    for (_pubkey, data) in &lo_accounts {
        let (_, bins) = LimitOrder::split_data(data)?;
        for bin in bins {
            all_bin_array_indexes.insert(BinArray::bin_id_to_bin_array_index(bin.bin_id)?);
        }
    }

    // 3. Fetch lb_pair state and all required bin arrays
    let all_bin_array_indexes: Vec<i32> = {
        let mut v: Vec<i32> = all_bin_array_indexes.into_iter().collect();
        v.sort();
        v
    };
    let all_bin_array_pubkeys: Vec<Pubkey> = all_bin_array_indexes
        .iter()
        .map(|&idx| derive_bin_array_pda(lb_pair, idx.into()))
        .collect();

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let collect_fee_mode = lb_pair_state.parameters.collect_fee_mode;

    let bin_array_map = fetch_bin_arrays(&rpc_client, &all_bin_array_pubkeys).await?;

    // 4. Parse and display each limit order using ParsedLimitOrder
    println!(
        "Found {} limit order(s) for owner {} on pair {}",
        lo_accounts.len(),
        owner,
        lb_pair
    );
    println!();

    for (lo_key, data) in &lo_accounts {
        let parsed = ParsedLimitOrder::parse(data, &bin_array_map, collect_fee_mode)?;

        println!("Limit Order: {}", lo_key);

        for r in &parsed.bins {
            let side = if r.is_ask { "Ask" } else { "Bid" };
            println!(
                "  Bin {} [{}] status={:?} empty={} deposit={} filled={} unfilled={} swapped={} feeX={} feeY={}",
                r.bin_id,
                side,
                r.status,
                r.is_empty,
                r.deposit_amount,
                r.fulfilled_amount,
                r.unfilled_amount,
                r.swapped_amount,
                r.fee_x,
                r.fee_y,
            );
        }

        let summary = &parsed.summary;
        println!("  ---");
        println!(
            "  Total deposit:   X={} Y={}",
            summary.total_deposit_x, summary.total_deposit_y
        );
        println!(
            "  Total filled:    X={} Y={}",
            summary.total_filled_x, summary.total_filled_y
        );
        println!(
            "  Total unfilled:  X={} Y={}",
            summary.total_unfilled_x, summary.total_unfilled_y
        );
        println!(
            "  Total swapped:   X={} Y={}",
            summary.total_swapped_x, summary.total_swapped_y
        );
        println!(
            "  Total fee:       X={} Y={}",
            summary.total_fee_x, summary.total_fee_y
        );

        println!(
            "  Withdrawable:    X={} Y={}",
            summary.withdrawable_x, summary.withdrawable_y
        );
        println!();
    }

    Ok(())
}
