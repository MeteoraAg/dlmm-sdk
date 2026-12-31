use crate::*;

#[derive(Debug, Parser)]
pub struct WithdrawIneligibleRewardParams {
    /// Address of the pool.
    pub lb_pair: Pubkey,
    /// Index of the reward: 0 or 1.
    #[clap(value_parser = value_parser!(u64).range(0..NUM_REWARDS as u64))]
    pub reward_index: u64,
}

pub async fn execute_withdraw_ineligible_reward<C: Deref<Target = impl Signer> + Clone>(
    params: WithdrawIneligibleRewardParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
) -> Result<()> {
    let WithdrawIneligibleRewardParams {
        lb_pair,
        reward_index,
    } = params;

    let rpc_client = program.rpc();

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let reward_vault = derive_reward_vault_pda(lb_pair, reward_index);
    let reward_mint = lb_pair_state.reward_infos[reward_index as usize].mint;
    let token_program = rpc_client.get_account(&reward_mint).await?.owner;

    let funder_token_account = get_or_create_ata(
        program,
        transaction_config,
        reward_mint,
        program.payer(),
        None,
    )
    .await?;

    let bin_array = derive_bin_array_pda(
        lb_pair,
        BinArray::bin_id_to_bin_array_index(lb_pair_state.active_id)?.into(),
    );

    let hooks = TransferHookAccounts {
        transfer_hook_reward: fetch_transfer_hook_accounts(
            &rpc_client,
            reward_mint,
            transfer_from_pool(lb_pair, reward_vault, funder_token_account, 0),
        )
        .await?,
        ..Default::default()
    };
    let (remaining_accounts_info, transfer_hook_accounts) = remaining_accounts_from_hooks(&hooks)?;

    let accounts = dlmm::client::accounts::WithdrawIneligibleReward {
        lb_pair,
        reward_vault,
        reward_mint,
        funder_token_account,
        funder: program.payer(),
        bin_array,
        token_program,
        memo_program: anchor_spl::memo::ID,
        event_authority: derive_event_authority_pda(),
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::WithdrawIneligibleReward {
        reward_index,
        remaining_accounts_info,
    }
    .data();

    let instruction = Instruction {
        program_id: dlmm::ID,
        accounts: [accounts, transfer_hook_accounts].concat(),
        data,
    };

    let request_builder = program.request();
    let signature = request_builder
        .instruction(instruction)
        .send_with_spinner_and_config(transaction_config)
        .await;

    println!("Withdraw ineligible reward. Signature: {signature:#?}");

    signature?;

    Ok(())
}
