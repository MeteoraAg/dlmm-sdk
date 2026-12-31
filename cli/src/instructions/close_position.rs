use crate::*;

#[derive(Debug, Parser)]
pub struct ClosePositionParams {
    pub position: Pubkey,
}

pub async fn execute_close_position<C: Deref<Target = impl Signer> + Clone>(
    params: ClosePositionParams,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<()> {
    let ClosePositionParams { position } = params;

    let rpc_client = program.rpc();
    let position_state: PositionV2 = rpc_client
        .get_account_and_deserialize(&position, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let event_authority = derive_event_authority_pda();

    let main_accounts = dlmm::client::accounts::ClosePosition2 {
        sender: program.payer(),
        rent_receiver: position_state.owner,
        position,
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::ClosePosition2 {}.data();
    let compute_budget_ix = ComputeBudgetInstruction::set_compute_unit_limit(1_400_000);

    let close_position_ix = Instruction {
        program_id: dlmm::ID,
        accounts: main_accounts,
        data,
    };

    let request_builder = program.request();
    let signature = request_builder
        .instruction(compute_budget_ix)
        .instruction(close_position_ix)
        .send_transaction(transaction_config)
        .await;

    println!("Close position. Signature: {:#?}", signature);

    signature?;

    Ok(())
}
