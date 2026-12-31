use std::collections::HashMap;
use std::fmt::Write;

use crate::*;
use anchor_lang::{prelude::Clock, solana_program::system_instruction};
use anchor_spl::associated_token::{
    get_associated_token_address_with_program_id,
    spl_associated_token_account::instruction::create_associated_token_account_idempotent,
};
use anchor_spl::token::spl_token;
use num_integer::Integer;
use solana_account::Account;
use solana_rpc_client::nonblocking::rpc_client::RpcClient;

pub fn position_bin_range_chunks(lower_bin_id: i32, upper_bin_id: i32) -> Vec<(i32, i32)> {
    let mut chunked_bin_range = vec![];
    let bin_range = upper_bin_id - lower_bin_id + 1;

    let (quotient, remainder) = bin_range.div_rem(&(DEFAULT_BIN_PER_POSITION as i32));
    let chunk = quotient + (remainder != 0) as i32;

    for i in 0..chunk {
        let min_bin_id = lower_bin_id + DEFAULT_BIN_PER_POSITION as i32 * i;
        let max_bin_id = std::cmp::min(
            min_bin_id + DEFAULT_BIN_PER_POSITION as i32 - 1,
            upper_bin_id,
        );

        chunked_bin_range.push((min_bin_id, max_bin_id));
    }

    chunked_bin_range
}

/// The bitmap extension account that a new pair needs for its first bin.
pub fn new_pair_bitmap_extension(lb_pair: Pubkey, active_id: i32) -> Result<Pubkey> {
    let index = BinArray::bin_id_to_bin_array_index(active_id)?;

    Ok(
        if (-BIN_ARRAY_BITMAP_SIZE..BIN_ARRAY_BITMAP_SIZE).contains(&index) {
            dlmm::ID
        } else {
            derive_bin_array_bitmap_extension(lb_pair)
        },
    )
}

/// Wraps one lamport when `mint` is SOL, as proof that the owner holds it.
pub fn wrap_sol_proof(
    owner: Pubkey,
    mint: Pubkey,
    token_account: Pubkey,
) -> Result<Vec<Instruction>> {
    if mint != spl_token::native_mint::ID {
        return Ok(vec![]);
    }

    Ok(vec![
        system_instruction::transfer(&owner, &token_account, 1),
        spl_token::instruction::sync_native(&spl_token::ID, &token_account)?,
    ])
}

pub async fn get_or_create_ata<C: Deref<Target = impl Signer> + Clone>(
    program: &Program<C>,
    transaction_config: TransactionConfig,
    token_mint: Pubkey,
    wallet_address: Pubkey,
) -> Result<Pubkey> {
    let rpc_client = program.rpc();
    let token_mint_owner = rpc_client.get_account(&token_mint).await?.owner;

    let user_ata = get_associated_token_address_with_program_id(
        &wallet_address,
        &token_mint,
        &token_mint_owner,
    );
    let user_ata_exists = rpc_client.get_account(&user_ata).await.is_ok();

    if !user_ata_exists {
        program
            .request()
            .instruction(create_associated_token_account_idempotent(
                &program.payer(),
                &wallet_address,
                &token_mint,
                &token_mint_owner,
            ))
            .send_transaction(transaction_config)
            .await?;
    }

    Ok(user_ata)
}

/// The wallet's token accounts for token X and token Y of the pair.
pub async fn get_or_create_pair_atas<C: Deref<Target = impl Signer> + Clone>(
    program: &Program<C>,
    transaction_config: TransactionConfig,
    lb_pair_state: &LbPair,
    wallet: Pubkey,
) -> Result<[Pubkey; 2]> {
    Ok([
        get_or_create_ata(
            program,
            transaction_config,
            lb_pair_state.token_x_mint,
            wallet,
        )
        .await?,
        get_or_create_ata(
            program,
            transaction_config,
            lb_pair_state.token_y_mint,
            wallet,
        )
        .await?,
    ])
}

pub struct SwapQuoteAccounts {
    pub lb_pair_state: LbPair,
    pub clock: Clock,
    pub mint_x_account: Account,
    pub mint_y_account: Account,
    pub bin_arrays: HashMap<Pubkey, BinArray>,
    pub bin_array_keys: Vec<Pubkey>,
}

pub async fn fetch_quote_required_accounts(
    rpc_client: &RpcClient,
    lb_pair: Pubkey,
    lb_pair_state: &LbPair,
    bin_arrays_for_swap: Vec<Pubkey>,
) -> Result<SwapQuoteAccounts> {
    let prerequisite_accounts = [
        lb_pair,
        solana_sdk_ids::sysvar::clock::ID,
        lb_pair_state.token_x_mint,
        lb_pair_state.token_y_mint,
    ];

    let accounts_to_fetch = [prerequisite_accounts.to_vec(), bin_arrays_for_swap.clone()].concat();

    let accounts = rpc_client.get_multiple_accounts(&accounts_to_fetch).await?;

    let mut index = 0;
    let lb_pair_account = accounts
        .get(index)
        .and_then(ToOwned::to_owned)
        .context("Failed to fetch lb pair account")?;
    let lb_pair_state = pod_read_unaligned_skip_disc(&lb_pair_account.data)?;

    index.inc();
    let clock_account = accounts
        .get(index)
        .and_then(ToOwned::to_owned)
        .context("Failed to fetch clock account")?;
    let clock: Clock = bincode::deserialize(clock_account.data.as_ref())?;

    index.inc();
    let mint_x_account = accounts
        .get(index)
        .and_then(ToOwned::to_owned)
        .context("Failed to fetch mint account")?;

    index.inc();
    let mint_y_account = accounts
        .get(index)
        .and_then(ToOwned::to_owned)
        .context("Failed to fetch mint account")?;

    let bin_array_accounts = accounts
        .get(prerequisite_accounts.len()..)
        .context("Failed to fetch bin array accounts")?
        .to_vec();

    let valid_bin_array_accounts = bin_array_accounts
        .into_iter()
        .zip(bin_arrays_for_swap.iter())
        .filter_map(|(account, &key)| {
            let account = account?;
            Some((
                key,
                pod_read_unaligned_skip_disc::<BinArray>(&account.data).ok()?,
            ))
        })
        .collect::<Vec<_>>();

    let bin_arrays = valid_bin_array_accounts
        .clone()
        .into_iter()
        .collect::<HashMap<_, _>>();

    let bin_array_keys = valid_bin_array_accounts
        .into_iter()
        .map(|(key, _)| key)
        .collect::<Vec<_>>();

    Ok(SwapQuoteAccounts {
        lb_pair_state,
        clock,
        mint_x_account,
        mint_y_account,
        bin_arrays,
        bin_array_keys,
    })
}

/// The transfers of token X and of token Y that a swap makes. `input` and
/// `output` are the user's token account and the amount moved.
pub fn swap_transfers(
    lb_pair: Pubkey,
    lb_pair_state: &LbPair,
    swap_for_y: bool,
    user: Pubkey,
    input: (Pubkey, u64),
    output: (Pubkey, u64),
) -> (TransferHookContext, TransferHookContext) {
    let (reserve_in, reserve_out) = if swap_for_y {
        (lb_pair_state.reserve_x, lb_pair_state.reserve_y)
    } else {
        (lb_pair_state.reserve_y, lb_pair_state.reserve_x)
    };
    let transfer_in = TransferHookContext {
        source: input.0,
        destination: reserve_in,
        authority: user,
        amount: input.1,
    };
    let transfer_out = transfer_from_pool(lb_pair, reserve_out, output.0, output.1);

    if swap_for_y {
        (transfer_in, transfer_out)
    } else {
        (transfer_out, transfer_in)
    }
}

pub fn format_position(position: &DynamicPosition) -> String {
    let mut out = format!(
        "LB Pair:          {}\n\
         Owner:            {}\n\
         Fee Owner:        {}\n\
         Bin Range:        [{}, {}]\n\
         Total X Amount:   {}\n\
         Total Y Amount:   {}\n\
         Fee X:            {}\n\
         Fee Y:            {}\n\
         Reward One:       {}\n\
         Reward Two:       {}\n\
         Claimed Fee X:    {}\n\
         Claimed Fee Y:    {}\n\
         Last Updated:     {}\n",
        position.lb_pair,
        position.owner,
        position.fee_owner,
        position.lower_bin_id,
        position.upper_bin_id,
        position.amount_x,
        position.amount_y,
        position.fee_x,
        position.fee_y,
        position.rewards[0],
        position.rewards[1],
        position.total_claimed_fee_x_amount,
        position.total_claimed_fee_y_amount,
        position.last_updated_at,
    );

    let active_bins: Vec<_> = position
        .bins
        .iter()
        .filter(|b| b.liquidity_share > 0 || b.fee_x > 0 || b.fee_y > 0)
        .collect();

    if !active_bins.is_empty() {
        let _ = writeln!(out, "Active Bins ({}):", active_bins.len());
        for b in active_bins {
            let _ = writeln!(
                out,
                "  Bin {:>7} | X: {:>20} Y: {:>20} | Fee X: {:>15} Fee Y: {:>15} | Reward: [{}, {}]",
                b.bin_id, b.amount_x, b.amount_y, b.fee_x, b.fee_y, b.rewards[0], b.rewards[1],
            );
        }
    }

    out
}
