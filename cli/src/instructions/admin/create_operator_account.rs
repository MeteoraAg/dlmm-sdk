use crate::*;

/// The operator permissions the program checks, by their bit in the operator account.
#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum OperatorPermission {
    InitializePresetParameter = 0,
    ClosePresetParameter = 1,
    SetPairStatus = 2,
    UpdateFeeParameters = 3,
    InitializePermissionedPool = 5,
    InitializeTokenBadge = 6,
    CloseTokenBadge = 7,
    UpdateRewardFunder = 9,
    GoToABin = 14,
}

impl OperatorPermission {
    pub fn mask(self) -> u128 {
        1 << self as u8
    }
}

#[derive(Debug, Parser)]
pub struct CreateOperatorAccountParams {
    /// Wallet that signs as the operator.
    pub whitelisted_signer: Pubkey,
    /// Permissions of the operator, separated by commas.
    #[clap(long, value_enum, value_delimiter = ',', required = true)]
    pub permissions: Vec<OperatorPermission>,
}

pub async fn execute_create_operator_account<C: Deref<Target = impl Signer> + Clone>(
    params: CreateOperatorAccountParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let CreateOperatorAccountParams {
        whitelisted_signer,
        permissions,
    } = params;

    let operator = derive_operator_pda(whitelisted_signer);
    let admin = admin_for_wallet(program.payer());

    let accounts = dlmm::client::accounts::CreateOperatorAccount {
        operator,
        whitelisted_signer,
        signer: admin,
        payer: admin,
        system_program: anchor_lang::system_program::ID,
    }
    .to_account_metas(None);

    let permission = permissions
        .iter()
        .fold(0, |mask, permission| mask | permission.mask());
    let data = dlmm::client::args::CreateOperatorAccount { permission }.data();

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
        &format!("Create operator account {operator}"),
    )
    .await
}
