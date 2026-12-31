use crate::*;
use instructions::*;

#[derive(Debug, Parser)]
pub struct ClaimRewardParams {
    pub lb_pair: Pubkey,
    pub reward_index: u64,
    pub position: Pubkey,
}

pub async fn execute_claim_reward<C: Deref<Target = impl Signer> + Clone>(
    params: ClaimRewardParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
    compute_unit_price: Option<Instruction>,
) -> Result<()> {
    let ClaimRewardParams {
        lb_pair,
        reward_index,
        position,
    } = params;

    let rpc_client = program.rpc();
    let reward_vault = derive_reward_vault_pda(lb_pair, reward_index);

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let position_state: PositionV2 = rpc_client
        .get_account_and_deserialize(&position, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let reward_info = lb_pair_state.reward_infos[reward_index as usize];
    let reward_mint = reward_info.mint;

    let reward_mint_program = rpc_client.get_account(&reward_mint).await?.owner;

    let user_token_account = get_or_create_ata(
        program,
        transaction_config,
        reward_mint,
        program.payer(),
        compute_unit_price.clone(),
    )
    .await?;

    let event_authority = derive_event_authority_pda();

    let main_accounts = dlmm::client::accounts::ClaimReward2 {
        lb_pair,
        reward_vault,
        reward_mint,
        memo_program: anchor_spl::memo::ID,
        token_program: reward_mint_program,
        position,
        user_token_account,
        sender: program.payer(),
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let (dynamic_position, _) =
        fetch_dynamic_position(&rpc_client, position, &lb_pair_state).await?;

    for (min_bin_id, max_bin_id) in
        position_bin_range_chunks(position_state.lower_bin_id, position_state.upper_bin_id)
    {
        let amount = dynamic_position
            .bins
            .iter()
            .filter(|bin| (min_bin_id..=max_bin_id).contains(&bin.bin_id))
            .map(|bin| bin.rewards[reward_index as usize])
            .sum();

        let hooks = TransferHookAccounts {
            transfer_hook_reward: fetch_transfer_hook_accounts(
                &rpc_client,
                reward_mint,
                transfer_from_pool(lb_pair, reward_vault, user_token_account, amount),
            )
            .await?,
            ..Default::default()
        };
        let (remaining_accounts_info, token_2022_remaining_accounts) =
            remaining_accounts_from_hooks(&hooks)?;

        let data = dlmm::client::args::ClaimReward2 {
            reward_index,
            min_bin_id,
            max_bin_id,
            remaining_accounts_info,
        }
        .data();

        let bin_arrays_account_meta =
            position_state.get_bin_array_accounts_meta_coverage_by_chunk(min_bin_id, max_bin_id)?;

        let accounts = [
            main_accounts.to_vec(),
            token_2022_remaining_accounts,
            bin_arrays_account_meta,
        ]
        .concat();

        let claim_reward_ix = Instruction {
            program_id: dlmm::ID,
            accounts,
            data,
        };

        let request_builder = program.request();
        let signature = request_builder
            .instruction(claim_reward_ix)
            .send_with_spinner_and_config(transaction_config)
            .await;

        println!("Claim reward. Signature: {:#?}", signature);

        signature?;
    }

    Ok(())
}
