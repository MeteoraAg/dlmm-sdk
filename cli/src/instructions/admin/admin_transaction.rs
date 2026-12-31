use crate::*;

const ADMIN: Pubkey = Pubkey::from_str_const("3YyYuJDv6nxq94DLioHnh6dizBDy5vjhnbipUTNU4z6r");
/// The admin of the local test build, which a keypair can sign for.
const LOCAL_ADMIN: Pubkey = Pubkey::from_str_const("bossj3JvwiNK7pvjr149DqdtJxf2gdygbcmEPTkb2F1");

pub fn admin_for_wallet(wallet: Pubkey) -> Pubkey {
    if wallet == LOCAL_ADMIN {
        LOCAL_ADMIN
    } else {
        ADMIN
    }
}

/// Sends the instruction when the wallet is its signer, and otherwise prints the
/// unsigned transaction message for the signing multisig to import.
pub async fn send_or_print_instruction<C: Deref<Target = impl Signer> + Clone>(
    program: &Program<C>,
    instruction: Instruction,
    signer: Pubkey,
    transaction_config: RpcSendTransactionConfig,
    description: &str,
) -> Result<()> {
    if signer == program.payer() {
        let signature = program
            .request()
            .instruction(instruction)
            .send_with_spinner_and_config(transaction_config)
            .await;

        println!("{description}. Signature: {signature:#?}");

        signature?;
    } else {
        let mut transaction = Transaction::new_with_payer(&[instruction], Some(&signer));
        transaction.message.recent_blockhash = program.rpc().get_latest_blockhash().await?;

        println!(
            "{description}. Not sent: {signer} has to sign this transaction message.\n{}",
            bs58::encode(transaction.message_data()).into_string()
        );
    }

    Ok(())
}
