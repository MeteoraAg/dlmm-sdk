use crate::*;
use instructions::*;

#[derive(Debug, Parser)]
pub struct ClaimFeeParams {
    /// Position address
    pub position: Pubkey,
}

pub async fn execute_claim_fee<C: Deref<Target = impl Signer> + Clone>(
    params: ClaimFeeParams,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
    compute_unit_price: Option<Instruction>,
) -> Result<()> {
    let ClaimFeeParams { position } = params;

    let rpc_client = program.rpc();
    let position_state: PositionV2 = rpc_client
        .get_account_and_deserialize(&position, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&position_state.lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let (user_token_x, user_token_y) = if position_state.fee_owner.eq(&Pubkey::default()) {
        let user_token_x = get_or_create_ata(
            program,
            transaction_config,
            lb_pair_state.token_x_mint,
            program.payer(),
            compute_unit_price.clone(),
        )
        .await?;

        let user_token_y = get_or_create_ata(
            program,
            transaction_config,
            lb_pair_state.token_y_mint,
            program.payer(),
            compute_unit_price.clone(),
        )
        .await?;

        (user_token_x, user_token_y)
    } else {
        let user_token_x = get_or_create_ata(
            program,
            transaction_config,
            lb_pair_state.token_x_mint,
            position_state.fee_owner,
            compute_unit_price.clone(),
        )
        .await?;

        let user_token_y = get_or_create_ata(
            program,
            transaction_config,
            lb_pair_state.token_y_mint,
            position_state.fee_owner,
            compute_unit_price.clone(),
        )
        .await?;

        (user_token_x, user_token_y)
    };

    let [token_program_x, token_program_y] = lb_pair_state.get_token_programs()?;

    let event_authority = derive_event_authority_pda();

    let main_accounts = dlmm::client::accounts::ClaimFee2 {
        lb_pair: position_state.lb_pair,
        sender: program.payer(),
        position,
        reserve_x: lb_pair_state.reserve_x,
        reserve_y: lb_pair_state.reserve_y,
        token_program_x,
        token_program_y,
        token_x_mint: lb_pair_state.token_x_mint,
        token_y_mint: lb_pair_state.token_y_mint,
        user_token_x,
        user_token_y,
        event_authority,
        program: dlmm::ID,
        memo_program: anchor_spl::memo::ID,
    }
    .to_account_metas(None);

    let (dynamic_position, _) =
        fetch_dynamic_position(&rpc_client, position, &lb_pair_state).await?;

    for (min_bin_id, max_bin_id) in
        position_bin_range_chunks(position_state.lower_bin_id, position_state.upper_bin_id)
    {
        let (amount_x, amount_y) = dynamic_position
            .bins
            .iter()
            .filter(|bin| (min_bin_id..=max_bin_id).contains(&bin.bin_id))
            .fold((0, 0), |(x, y), bin| (x + bin.fee_x, y + bin.fee_y));

        let (remaining_accounts_info, token_2022_remaining_accounts) = fetch_pair_transfer_hooks(
            &rpc_client,
            &lb_pair_state,
            transfer_from_pool(
                position_state.lb_pair,
                lb_pair_state.reserve_x,
                user_token_x,
                amount_x,
            ),
            transfer_from_pool(
                position_state.lb_pair,
                lb_pair_state.reserve_y,
                user_token_y,
                amount_y,
            ),
        )
        .await?;

        let data = dlmm::client::args::ClaimFee2 {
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

        let claim_fee_ix = Instruction {
            program_id: dlmm::ID,
            accounts,
            data,
        };

        let mut request_builder = program.request();

        if let Some(compute_unit_price_ix) = compute_unit_price.clone() {
            request_builder = request_builder.instruction(compute_unit_price_ix);
        }

        let signature = request_builder
            .instruction(claim_fee_ix)
            .send_with_spinner_and_config(transaction_config)
            .await;

        println!("Claim fee. Signature: {:#?}", signature);

        signature?;
    }

    Ok(())
}
