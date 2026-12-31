use crate::*;

#[derive(Debug, Parser)]
pub struct InitBinArrayBitmapExtensionParams {
    /// Address of the pool.
    pub lb_pair: Pubkey,
}

pub async fn execute_initialize_bin_array_bitmap_extension<
    C: Deref<Target = impl Signer> + Clone,
>(
    params: InitBinArrayBitmapExtensionParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let InitBinArrayBitmapExtensionParams { lb_pair } = params;

    let bin_array_bitmap_extension = derive_bin_array_bitmap_extension(lb_pair);

    let accounts = dlmm::client::accounts::InitializeBinArrayBitmapExtension {
        lb_pair,
        bin_array_bitmap_extension,
        funder: program.payer(),
        system_program: anchor_lang::system_program::ID,
        rent: solana_sdk_ids::sysvar::rent::ID,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::InitializeBinArrayBitmapExtension {}.data();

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

    println!(
        "Initialize bin array bitmap extension {bin_array_bitmap_extension}. Signature: {signature:#?}"
    );

    signature?;

    Ok(())
}
