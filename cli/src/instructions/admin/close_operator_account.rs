use crate::*;

#[derive(Debug, Parser)]
pub struct CloseOperatorAccountParams {
    /// Wallet whose operator account to close.
    #[clap(long)]
    pub whitelisted_signer: Pubkey,
}

pub async fn execute_close_operator_account<C: Deref<Target = impl Signer> + Clone>(
    params: CloseOperatorAccountParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let CloseOperatorAccountParams { whitelisted_signer } = params;

    let operator = derive_operator_pda(whitelisted_signer);

    // The admin takes the rent even when the operator closes its own account.
    let admin = admin_for_wallet(program.payer());
    let signer = if whitelisted_signer == program.payer() {
        whitelisted_signer
    } else {
        admin
    };

    let accounts = dlmm::client::accounts::CloseOperatorAccount {
        operator,
        signer,
        rent_receiver: admin,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::CloseOperatorAccount {}.data();

    let instruction = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    send_or_print_instruction(
        program,
        instruction,
        signer,
        transaction_config,
        &format!("Close operator account {operator}"),
    )
    .await
}
