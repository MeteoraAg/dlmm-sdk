use crate::*;

#[derive(Debug, Parser)]
pub struct SetPreactivationDurationParam {
    /// Address of the permissioned pool.
    pub lb_pair: Pubkey,
    /// Slots or seconds before activation in which the pre-activation swap address can trade, following the pool's activation type.
    pub pre_activation_duration: u64,
}

pub async fn execute_set_pre_activation_duration<C: Deref<Target = impl Signer> + Clone>(
    params: SetPreactivationDurationParam,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let SetPreactivationDurationParam {
        lb_pair,
        pre_activation_duration,
    } = params;

    let accounts = dlmm::client::accounts::SetPreActivationDuration {
        lb_pair,
        signer: program.payer(),
    }
    .to_account_metas(None);

    let data = dlmm::client::args::SetPreActivationDuration {
        pre_activation_duration,
    }
    .data();

    let set_pre_activation_slot_duration_ix = Instruction {
        accounts,
        data,
        program_id: dlmm::ID,
    };

    let request_builder = program.request();

    let signature = request_builder
        .instruction(set_pre_activation_slot_duration_ix)
        .send_with_spinner_and_config(transaction_config)
        .await;

    println!("Set pre activation duration. Signature: {:#?}", signature);

    signature?;

    Ok(())
}
