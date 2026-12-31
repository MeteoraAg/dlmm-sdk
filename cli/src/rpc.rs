//! Accounts the commands read over RPC.
use std::collections::HashMap;

use anchor_lang::{prelude::Clock, Discriminator};
use anchor_spl::token_interface::Mint;
use commons::dlmm::accounts::{BinArray, LbPair, LimitOrder, PositionV2};
use commons::dlmm::types::RemainingAccountsInfo;
use commons::*;
use solana_account::Account;
use solana_rpc_client::nonblocking::rpc_client::RpcClient;
use solana_rpc_client_api::{
    config::RpcProgramAccountsConfig,
    filter::{Memcmp, RpcFilterType},
};
use tokio::{runtime::Handle, task::block_in_place};

use crate::*;

pub trait RpcClientExtension {
    async fn get_account_and_deserialize<T>(
        &self,
        pubkey: &Pubkey,
        deserialize_fn: fn(Account) -> Result<T>,
    ) -> Result<T>;
}

impl RpcClientExtension for RpcClient {
    async fn get_account_and_deserialize<T>(
        &self,
        pubkey: &Pubkey,
        deserialize_fn: fn(Account) -> Result<T>,
    ) -> Result<T> {
        let account = self.get_account(pubkey).await?;
        deserialize_fn(account)
    }
}

/// Decode an anchor account from raw account data bytes.
/// Strips the 8-byte discriminator and reads exactly `size_of::<T>()` bytes.
pub fn pod_read_unaligned_skip_disc<T: bytemuck::AnyBitPattern>(account_data: &[u8]) -> Result<T> {
    let size = std::mem::size_of::<T>();
    ensure!(
        account_data.len() >= 8 + size,
        "account data too short: expected at least {} bytes, got {}",
        8 + size,
        account_data.len()
    );
    Ok(bytemuck::pod_read_unaligned(&account_data[8..8 + size]))
}

pub fn position_filter_by_wallet_and_pair(wallet: Pubkey, pair: Pubkey) -> Vec<RpcFilterType> {
    let discriminator_filter =
        RpcFilterType::Memcmp(Memcmp::new_base58_encoded(0, PositionV2::DISCRIMINATOR));

    let position_pair_filter =
        RpcFilterType::Memcmp(Memcmp::new_base58_encoded(8, &pair.to_bytes()));

    let position_owner_filter = RpcFilterType::Memcmp(Memcmp::new_base58_encoded(
        8 + std::mem::size_of::<Pubkey>(),
        &wallet.to_bytes(),
    ));

    vec![
        discriminator_filter,
        position_pair_filter,
        position_owner_filter,
    ]
}

pub fn limit_order_filter_by_owner_and_pair(owner: Pubkey, pair: Pubkey) -> Vec<RpcFilterType> {
    let discriminator_filter =
        RpcFilterType::Memcmp(Memcmp::new_base58_encoded(0, LimitOrder::DISCRIMINATOR));

    let pair_filter = RpcFilterType::Memcmp(Memcmp::new_base58_encoded(8, &pair.to_bytes()));

    let owner_filter = RpcFilterType::Memcmp(Memcmp::new_base58_encoded(
        8 + std::mem::size_of::<Pubkey>(),
        &owner.to_bytes(),
    ));

    vec![discriminator_filter, pair_filter, owner_filter]
}

/// The DLMM accounts that match `config`, with their data.
pub async fn fetch_program_accounts(
    rpc_client: &RpcClient,
    config: RpcProgramAccountsConfig,
) -> Result<Vec<(Pubkey, Vec<u8>)>> {
    rpc_client
        .get_program_ui_accounts_with_config(&dlmm::ID, config)
        .await?
        .into_iter()
        .map(|(key, account)| {
            let data = account
                .data
                .decode()
                .context("Failed to decode account data")?;
            Ok((key, data))
        })
        .collect()
}

pub async fn fetch_clock(rpc_client: &RpcClient) -> Result<Clock> {
    let account = rpc_client
        .get_account(&solana_sdk_ids::sysvar::clock::ID)
        .await?;
    Ok(bincode::deserialize(&account.data)?)
}

/// The bin arrays that exist among `keys`, by address.
pub async fn fetch_bin_arrays(
    rpc_client: &RpcClient,
    keys: &[Pubkey],
) -> Result<HashMap<Pubkey, BinArray>> {
    let mut bin_arrays = HashMap::new();
    for chunk in keys.chunks(100) {
        let accounts = rpc_client.get_multiple_accounts(chunk).await?;
        for (key, account) in chunk.iter().zip(accounts) {
            if let Some(account) = account {
                bin_arrays.insert(*key, pod_read_unaligned_skip_disc(&account.data)?);
            }
        }
    }
    Ok(bin_arrays)
}

/// What the position holds and can claim now, with the bin arrays it was read from.
pub async fn fetch_dynamic_position(
    rpc_client: &RpcClient,
    position: Pubkey,
    lb_pair_state: &LbPair,
) -> Result<(DynamicPosition, HashMap<Pubkey, BinArray>)> {
    let position_account = rpc_client.get_account(&position).await?;
    let position_state: PositionV2 = pod_read_unaligned_skip_disc(&position_account.data)?;
    let bin_arrays =
        fetch_bin_arrays(rpc_client, &position_state.get_bin_array_keys_coverage()?).await?;
    let clock = fetch_clock(rpc_client).await?;

    let dynamic_position = DynamicPosition::parse(
        &position_account.data,
        lb_pair_state,
        &bin_arrays,
        clock.unix_timestamp,
    )?;

    Ok((dynamic_position, bin_arrays))
}

/// The decimals of mint X and mint Y.
pub async fn fetch_pair_decimals(
    rpc_client: &RpcClient,
    lb_pair_state: &LbPair,
) -> Result<[u8; 2]> {
    let mut accounts = rpc_client
        .get_multiple_accounts(&[lb_pair_state.token_x_mint, lb_pair_state.token_y_mint])
        .await?;

    let mut decimals = |index: usize| -> Result<u8> {
        let account = accounts[index].take().context("token mint not found")?;
        Ok(Mint::try_deserialize(&mut account.data.as_ref())?.decimals)
    };

    Ok([decimals(0)?, decimals(1)?])
}

/// A transfer out of one of the pair's reserves or reward vaults.
pub fn transfer_from_pool(
    lb_pair: Pubkey,
    source: Pubkey,
    destination: Pubkey,
    amount: u64,
) -> TransferHookContext {
    TransferHookContext {
        source,
        destination,
        authority: lb_pair,
        amount,
    }
}

/// The accounts the transfer hook of `mint` needs for this transfer.
pub async fn fetch_transfer_hook_accounts(
    rpc_client: &RpcClient,
    mint: Pubkey,
    transfer: TransferHookContext,
) -> Result<Vec<AccountMeta>> {
    let mint_account = rpc_client.get_account(&mint).await?;

    get_extra_account_metas_for_transfer_hook(mint, &mint_account.data, transfer, |address| {
        let response = block_in_place(|| {
            Handle::current()
                .block_on(rpc_client.get_account_with_commitment(&address, rpc_client.commitment()))
        })?;
        std::result::Result::Ok(response.value.map(|account| account.data))
    })
    .map_err(|e| anyhow!(e))
}

/// Remaining accounts for a transfer of token X and one of token Y.
pub async fn fetch_pair_transfer_hooks(
    rpc_client: &RpcClient,
    lb_pair_state: &LbPair,
    transfer_x: TransferHookContext,
    transfer_y: TransferHookContext,
) -> Result<(RemainingAccountsInfo, Vec<AccountMeta>)> {
    let hooks = TransferHookAccounts {
        transfer_hook_x: fetch_transfer_hook_accounts(
            rpc_client,
            lb_pair_state.token_x_mint,
            transfer_x,
        )
        .await?,
        transfer_hook_y: fetch_transfer_hook_accounts(
            rpc_client,
            lb_pair_state.token_y_mint,
            transfer_y,
        )
        .await?,
        ..Default::default()
    };

    Ok(remaining_accounts_from_hooks(&hooks)?)
}
