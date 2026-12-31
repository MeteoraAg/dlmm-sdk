use crate::*;
use anchor_lang::AccountDeserialize;
use anchor_spl::token_interface::Mint;
use instructions::*;

#[derive(Debug, Parser)]
pub struct RemoveLiquidityByPriceRangeParameters {
    /// Address of the pair
    pub lb_pair: Pubkey,
    // base position path
    pub base_position_key: Pubkey,
    /// min price
    pub min_price: f64,
    /// max price
    pub max_price: f64,
}

pub async fn execute_remove_liquidity_by_price_range<C: Deref<Target = impl Signer> + Clone>(
    params: RemoveLiquidityByPriceRangeParameters,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<()> {
    let RemoveLiquidityByPriceRangeParameters {
        lb_pair,
        base_position_key,
        min_price,
        max_price,
    } = params;

    let rpc_client = program.rpc();

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let bin_step = lb_pair_state.bin_step;
    let [token_x_program, token_y_program] = lb_pair_state.get_token_programs()?;

    let mut accounts = rpc_client
        .get_multiple_accounts(&[lb_pair_state.token_x_mint, lb_pair_state.token_y_mint])
        .await?;

    let token_mint_base_account = accounts[0].take().context("token_mint_base not found")?;
    let token_mint_quote_account = accounts[1].take().context("token_mint_quote not found")?;

    let token_mint_base = Mint::try_deserialize(&mut token_mint_base_account.data.as_ref())?;
    let token_mint_quote = Mint::try_deserialize(&mut token_mint_quote_account.data.as_ref())?;

    let min_price_per_lamport = price_per_token_to_per_lamport(
        min_price,
        token_mint_base.decimals,
        token_mint_quote.decimals,
    )
    .context("price_per_token_to_per_lamport overflow")?;

    let min_active_id = get_id_from_price(bin_step, &min_price_per_lamport, Rounding::Up)
        .context("get_id_from_price overflow")?;

    let max_price_per_lamport = price_per_token_to_per_lamport(
        max_price,
        token_mint_base.decimals,
        token_mint_quote.decimals,
    )
    .context("price_per_token_to_per_lamport overflow")?;

    let max_active_id = get_id_from_price(bin_step, &max_price_per_lamport, Rounding::Up)
        .context("get_id_from_price overflow")?;

    assert!(min_active_id < max_active_id);

    let event_authority = derive_event_authority_pda();

    let bin_array_bitmap_extension = derive_bin_array_bitmap_extension(lb_pair);
    let bin_array_bitmap_extension = rpc_client
        .get_account(&bin_array_bitmap_extension)
        .await
        .ok()
        .filter(|account| account.owner == dlmm::ID)
        .map(|_| bin_array_bitmap_extension)
        .or(Some(dlmm::ID));

    let width = DEFAULT_BIN_PER_POSITION as i32;

    for i in min_active_id..=max_active_id {
        let position = derive_position_pda(lb_pair, base_position_key, i, width);

        let position_account = rpc_client.get_account(&position).await;
        if let std::result::Result::Ok(account) = position_account {
            let position_state: PositionV2 = pod_read_unaligned_skip_disc(&account.data)?;

            let bin_arrays_account_meta = position_state.get_bin_array_accounts_meta_coverage()?;

            let (dynamic_position, _) =
                fetch_dynamic_position(&rpc_client, position, &lb_pair_state).await?;

            let fee_recipient = if position_state.fee_owner == Pubkey::default() {
                position_state.owner
            } else {
                position_state.fee_owner
            };

            let [user_token_x, user_token_y] = get_or_create_pair_atas(
                program,
                transaction_config,
                &lb_pair_state,
                position_state.owner,
            )
            .await?;
            let [fee_token_x, fee_token_y] =
                get_or_create_pair_atas(program, transaction_config, &lb_pair_state, fee_recipient)
                    .await?;

            let mut instructions =
                vec![ComputeBudgetInstruction::set_compute_unit_limit(1_400_000)];

            let main_accounts = dlmm::client::accounts::RemoveLiquidityByRange2 {
                position,
                lb_pair,
                bin_array_bitmap_extension,
                user_token_x,
                user_token_y,
                reserve_x: lb_pair_state.reserve_x,
                reserve_y: lb_pair_state.reserve_y,
                token_x_mint: lb_pair_state.token_x_mint,
                token_y_mint: lb_pair_state.token_y_mint,
                sender: program.payer(),
                token_x_program,
                token_y_program,
                memo_program: anchor_spl::memo::ID,
                event_authority,
                program: dlmm::ID,
            }
            .to_account_metas(None);

            let (remaining_accounts_info, transfer_hook_accounts) = fetch_pair_transfer_hooks(
                &rpc_client,
                &lb_pair_state,
                transfer_from_pool(
                    lb_pair,
                    lb_pair_state.reserve_x,
                    user_token_x,
                    dynamic_position.amount_x,
                ),
                transfer_from_pool(
                    lb_pair,
                    lb_pair_state.reserve_y,
                    user_token_y,
                    dynamic_position.amount_y,
                ),
            )
            .await?;

            let data = dlmm::client::args::RemoveLiquidityByRange2 {
                from_bin_id: position_state.lower_bin_id,
                to_bin_id: position_state.upper_bin_id,
                bps_to_remove: BASIS_POINT_MAX,
                remaining_accounts_info,
            }
            .data();

            let accounts = [
                main_accounts.to_vec(),
                transfer_hook_accounts,
                bin_arrays_account_meta.clone(),
            ]
            .concat();

            let withdraw_all_ix = Instruction {
                program_id: dlmm::ID,
                accounts,
                data,
            };

            instructions.push(withdraw_all_ix);

            let main_accounts = dlmm::client::accounts::ClaimFee2 {
                lb_pair,
                position,
                sender: program.payer(),
                reserve_x: lb_pair_state.reserve_x,
                reserve_y: lb_pair_state.reserve_y,
                token_x_mint: lb_pair_state.token_x_mint,
                token_y_mint: lb_pair_state.token_y_mint,
                token_program_x: token_x_program,
                token_program_y: token_y_program,
                memo_program: anchor_spl::memo::ID,
                event_authority,
                program: dlmm::ID,
                user_token_x: fee_token_x,
                user_token_y: fee_token_y,
            }
            .to_account_metas(None);

            let (remaining_accounts_info, transfer_hook_accounts) = fetch_pair_transfer_hooks(
                &rpc_client,
                &lb_pair_state,
                transfer_from_pool(
                    lb_pair,
                    lb_pair_state.reserve_x,
                    fee_token_x,
                    dynamic_position.fee_x,
                ),
                transfer_from_pool(
                    lb_pair,
                    lb_pair_state.reserve_y,
                    fee_token_y,
                    dynamic_position.fee_y,
                ),
            )
            .await?;

            let data = dlmm::client::args::ClaimFee2 {
                min_bin_id: position_state.lower_bin_id,
                max_bin_id: position_state.upper_bin_id,
                remaining_accounts_info,
            }
            .data();

            let accounts = [
                main_accounts.to_vec(),
                transfer_hook_accounts,
                bin_arrays_account_meta,
            ]
            .concat();

            let claim_fee_ix = Instruction {
                program_id: dlmm::ID,
                accounts,
                data,
            };

            instructions.push(claim_fee_ix);

            let accounts = dlmm::client::accounts::ClosePosition2 {
                position,
                sender: program.payer(),
                rent_receiver: position_state.owner,
                event_authority,
                program: dlmm::ID,
            }
            .to_account_metas(None);

            let data = dlmm::client::args::ClosePosition2 {}.data();

            let close_position_ix = Instruction {
                program_id: dlmm::ID,
                accounts,
                data,
            };

            instructions.push(close_position_ix);

            let request_builder = instructions
                .into_iter()
                .fold(program.request(), |builder, ix| builder.instruction(ix));
            let signature = request_builder.send_transaction(transaction_config).await;

            println!(
                "Close position {}. Min bin id {}, Max bin id {}. Signature: {signature:#?}",
                position, position_state.lower_bin_id, position_state.upper_bin_id
            );

            signature?;
        }
    }
    Ok(())
}
