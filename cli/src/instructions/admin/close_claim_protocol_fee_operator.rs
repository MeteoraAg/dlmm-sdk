use crate::*;

#[derive(Debug, Parser)]
pub struct CloseClaimFeeOperatorParams {
    /// Wallet the claim protocol fee operator account was created for.
    #[clap(long)]
    pub operator: Pubkey,
}

pub async fn execute_close_claim_protocol_fee_operator<C: Deref<Target = impl Signer> + Clone>(
    params: CloseClaimFeeOperatorParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let CloseClaimFeeOperatorParams { operator } = params;

    let claim_fee_operator = derive_claim_protocol_fee_operator_pda(operator);

    let admin = admin_for_wallet(program.payer());

    let accounts = dlmm::client::accounts::CloseClaimFeeOperatorAccount {
        claim_fee_operator,
        rent_receiver: admin,
        signer: admin,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::CloseClaimFeeOperatorAccount {}.data();

    let instruction = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    send_or_print_instruction(
        program,
        instruction,
        admin,
        transaction_config,
        &format!("Close claim protocol fee operator {claim_fee_operator}"),
    )
    .await
}
