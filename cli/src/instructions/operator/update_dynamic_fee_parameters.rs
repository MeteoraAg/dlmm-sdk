use crate::*;

#[derive(Debug, Parser)]
pub struct UpdateDynamicFeeParams {
    /// Address of the pool.
    pub lb_pair: Pubkey,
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
}

pub async fn execute_update_dynamic_fee_parameters<C: Deref<Target = impl Signer> + Clone>(
    params: UpdateDynamicFeeParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let UpdateDynamicFeeParams {
        lb_pair,
        filter_period,
        decay_period,
        reduction_factor,
        variable_fee_control,
        max_volatility_accumulator,
    } = params;

    let operator = derive_operator_pda(program.payer());
    let event_authority = derive_event_authority_pda();

    let accounts = dlmm::client::accounts::UpdateDynamicFeeParameters {
        lb_pair,
        operator,
        signer: program.payer(),
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::UpdateDynamicFeeParameters {
        fee_parameter: DynamicFeeParameter {
            filter_period,
            decay_period,
            reduction_factor,
            variable_fee_control,
            max_volatility_accumulator,
        },
    }
    .data();

    let instruction = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let request_builder = program.request();
    let signature = request_builder
        .instruction(instruction)
        .send_with_spinner_and_config(transaction_config)
        .await;

    println!("Update dynamic fee parameters. Signature: {signature:#?}");

    signature?;

    Ok(())
}
