use anchor_lang::Discriminator;
use solana_rpc_client_api::{
    config::{RpcAccountInfoConfig, RpcProgramAccountsConfig},
    filter::{Memcmp, RpcFilterType},
};

use crate::*;

#[derive(Debug, Parser)]
pub struct InitPresetParameters {
    /// Price step between two bins, in bps.
    pub bin_step: u16,
    /// The base fee rate is base_factor * bin_step * 10 * 10^base_fee_power_factor, out of 10^9.
    pub base_factor: u16,
    /// Seconds after a swap during which the volatility reference is kept.
    pub filter_period: u16,
    /// Seconds after a swap after which the volatility reference resets to zero.
    pub decay_period: u16,
    /// Share of the volatility accumulator kept between the filter and decay periods, in bps.
    pub reduction_factor: u16,
    /// Scale of the variable fee.
    pub variable_fee_control: u32,
    /// Cap of the volatility accumulator, which bounds the variable fee.
    pub max_volatility_accumulator: u32,
    /// Share of the swap fee that the protocol keeps, in bps.
    pub protocol_share: u16,
    /// Power of ten that multiplies the base fee.
    pub base_fee_power_factor: u8,
    /// Token the pool collects fees in: 0 is the input token, 1 is token Y only.
    #[clap(long, default_value_t = 0, value_parser = value_parser!(u8).range(0..=1))]
    pub collect_fee_mode: u8,
}

/// The index after the highest one in use, because closed presets leave gaps.
fn next_preset_index(indexes: impl Iterator<Item = u16>) -> Result<u16> {
    match indexes.max() {
        Some(index) => index.checked_add(1).context("no preset index left"),
        None => Ok(0),
    }
}

pub async fn execute_initialize_preset_parameter<C: Deref<Target = impl Signer> + Clone>(
    params: InitPresetParameters,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<Pubkey> {
    let InitPresetParameters {
        base_factor,
        bin_step,
        decay_period,
        filter_period,
        max_volatility_accumulator,
        protocol_share,
        reduction_factor,
        variable_fee_control,
        base_fee_power_factor,
        collect_fee_mode,
    } = params;

    let rpc_client = program.rpc();

    let preset_indexes = fetch_program_accounts(
        &rpc_client,
        RpcProgramAccountsConfig {
            filters: Some(vec![RpcFilterType::Memcmp(Memcmp::new_base58_encoded(
                0,
                PresetParameter2::DISCRIMINATOR,
            ))]),
            account_config: RpcAccountInfoConfig {
                encoding: Some(UiAccountEncoding::Base64),
                ..Default::default()
            },
            ..Default::default()
        },
    )
    .await?
    .into_iter()
    .map(|(_, data)| Ok(pod_read_unaligned_skip_disc::<PresetParameter2>(&data)?.index))
    .collect::<Result<Vec<_>>>()?;

    let index = next_preset_index(preset_indexes.into_iter())?;

    let preset_parameter = derive_preset_parameter_pda_v2(index);

    let operator = derive_operator_pda(program.payer());

    let accounts = dlmm::client::accounts::InitializePresetParameter {
        preset_parameter,
        operator,
        signer: program.payer(),
        payer: program.payer(),
        system_program: anchor_lang::system_program::ID,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::InitializePresetParameter {
        ix: InitPresetParametersIx {
            index,
            bin_step,
            base_factor,
            filter_period,
            decay_period,
            reduction_factor,
            variable_fee_control,
            max_volatility_accumulator,
            protocol_share,
            base_fee_power_factor,
            concrete_function_type: 0,
            collect_fee_mode,
        },
    }
    .data();

    let init_preset_param_ix = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let request_builder = program.request();
    let signature = request_builder
        .instruction(init_preset_param_ix)
        .send_with_spinner_and_config(transaction_config)
        .await;

    println!(
        "Initialize preset parameter {}. Signature: {signature:#?}",
        preset_parameter
    );

    signature?;

    Ok(preset_parameter)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_preset_index_skips_the_gap_of_a_closed_preset() {
        assert_eq!(next_preset_index([0, 2].into_iter()).unwrap(), 3);
        assert_eq!(next_preset_index([].into_iter()).unwrap(), 0);
    }
}
