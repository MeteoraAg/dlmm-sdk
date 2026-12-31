use anchor_lang::Discriminator;
use solana_rpc_client_api::{
    config::{RpcAccountInfoConfig, RpcProgramAccountsConfig},
    filter::{Memcmp, RpcFilterType},
};

use crate::*;

fn base_fee_pct(bin_step: u16, base_factor: u16, base_fee_power_factor: u8) -> f64 {
    let fee_rate = u128::from(bin_step)
        * u128::from(base_factor)
        * 10
        * 10u128.pow(base_fee_power_factor.into());

    (fee_rate * 100) as f64 / FEE_DENOMINATOR as f64
}

pub async fn execute_list_all_bin_step<C: Deref<Target = impl Signer> + Clone>(
    program: &Program<C>,
) -> Result<()> {
    let rpc_client = program.rpc();

    let account_config = RpcAccountInfoConfig {
        encoding: Some(UiAccountEncoding::Base64),
        data_slice: Some(UiDataSliceConfig {
            offset: 0,
            length: 0,
        }),
        ..Default::default()
    };

    let preset_parameter_keys = fetch_program_accounts(
        &rpc_client,
        RpcProgramAccountsConfig {
            filters: Some(vec![RpcFilterType::Memcmp(Memcmp::new_base58_encoded(
                0,
                PresetParameter::DISCRIMINATOR,
            ))]),
            account_config: account_config.clone(),
            ..Default::default()
        },
    )
    .await?
    .into_iter()
    .map(|(key, _)| key)
    .collect::<Vec<_>>();

    let preset_parameter_v2_keys = fetch_program_accounts(
        &rpc_client,
        RpcProgramAccountsConfig {
            filters: Some(vec![RpcFilterType::Memcmp(Memcmp::new_base58_encoded(
                0,
                PresetParameter2::DISCRIMINATOR,
            ))]),
            account_config,
            ..Default::default()
        },
    )
    .await?
    .into_iter()
    .map(|(key, _)| key)
    .collect::<Vec<_>>();

    let all_versioned_keys = [preset_parameter_keys, preset_parameter_v2_keys].concat();

    for keys in all_versioned_keys.chunks(100) {
        let accounts = rpc_client.get_multiple_accounts(keys).await?;
        for (key, account) in keys.iter().zip(accounts) {
            if let Some(account) = account {
                let mut disc = [0u8; 8];
                disc.copy_from_slice(&account.data[..8]);

                let (bin_step, base_factor, base_fee_power_factor) =
                    if disc == PresetParameter::DISCRIMINATOR {
                        let state = PresetParameter::try_deserialize(&mut account.data.as_ref())?;
                        (state.bin_step, state.base_factor, 0)
                    } else if disc == PresetParameter2::DISCRIMINATOR {
                        let state: PresetParameter2 = pod_read_unaligned_skip_disc(&account.data)?;
                        (
                            state.bin_step,
                            state.base_factor,
                            state.base_fee_power_factor,
                        )
                    } else {
                        continue;
                    };

                let base_fee = base_fee_pct(bin_step, base_factor, base_fee_power_factor);

                println!(
                    "Preset Pubkey: {}. Bin step {}. Base fee: {}%",
                    key, bin_step, base_fee
                );
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_fee_pct_follows_the_program_formula() {
        assert_eq!(base_fee_pct(100, 10_000, 0), 1.0);
        assert_eq!(base_fee_pct(1, 10_000, 1), 0.1);
    }
}
