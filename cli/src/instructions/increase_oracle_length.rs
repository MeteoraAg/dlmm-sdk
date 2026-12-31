use crate::*;

#[derive(Debug, Parser)]
pub struct IncreaseOracleLengthParams {
    /// Address of the pool.
    pub lb_pair: Pubkey,
    /// Number of observation slots to add.
    pub length_to_add: u64,
}

pub async fn execute_increase_oracle_length<C: Deref<Target = impl Signer> + Clone>(
    params: IncreaseOracleLengthParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let IncreaseOracleLengthParams {
        lb_pair,
        length_to_add,
    } = params;

    let oracle = derive_oracle_pda(lb_pair);
    let event_authority = derive_event_authority_pda();

    let accounts = dlmm::client::accounts::IncreaseOracleLength {
        funder: program.payer(),
        oracle,
        system_program: anchor_lang::system_program::ID,
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::IncreaseOracleLength { length_to_add }.data();

    let increase_length_ix = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let request_builder = program.request();
    let signature = request_builder
        .instruction(increase_length_ix)
        .send_with_spinner_and_config(transaction_config)
        .await;

    println!("Increase oracle {oracle} length. Signature: {signature:#?}");

    signature?;

    Ok(())
}
