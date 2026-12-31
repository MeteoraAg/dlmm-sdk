use anchor_client::*;
use anchor_lang::prelude::{AccountMeta, Pubkey};
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::AccountDeserialize;
use anchor_lang::InstructionData;
use anchor_lang::ToAccountMetas;
use anyhow::*;
use clap::*;
use commons::dlmm::accounts::*;
use commons::dlmm::types::*;
use commons::Rounding;
use commons::*;
use instructions::set_pair_status_permissionless::execute_set_pair_status_permissionless;
use solana_account_decoder_client_types::*;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_keypair::{read_keypair_file, Keypair};
use std::ops::Deref;
use std::rc::Rc;
use std::time::Duration;

mod args;
mod instructions;
mod math;
mod rpc;

use args::*;
use instructions::*;
use math::*;
use rpc::*;

fn get_set_compute_unit_price_ix(micro_lamports: u64) -> Option<Instruction> {
    if micro_lamports > 0 {
        Some(ComputeBudgetInstruction::set_compute_unit_price(
            micro_lamports,
        ))
    } else {
        None
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    let payer =
        read_keypair_file(cli.config_override.wallet).expect("Wallet keypair file not found");

    println!("Wallet {:#?}", payer.pubkey());

    let commitment_config = CommitmentConfig::confirmed();

    let program_id = match &cli.config_override.cluster {
        Cluster::Localnet => dlmm::ID,
        _ => "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"
            .parse::<Pubkey>()
            .unwrap(),
    };

    let client = Client::new_with_options(
        cli.config_override.cluster,
        Rc::new(payer),
        commitment_config,
    );

    let program = client.program(program_id)?;

    let transaction_config: RpcSendTransactionConfig = RpcSendTransactionConfig {
        skip_preflight: false,
        preflight_commitment: Some(commitment_config.commitment),
        encoding: None,
        max_retries: None,
        min_context_slot: None,
    };

    let compute_unit_price_ix = get_set_compute_unit_price_ix(cli.config_override.priority_fee);

    match cli.command {
        DLMMCommand::InitializePair2(params) => {
            execute_initialize_lb_pair2(params, &program, transaction_config).await?;
        }
        DLMMCommand::InitializePair(params) => {
            execute_initialize_lb_pair(params, &program, transaction_config).await?;
        }
        DLMMCommand::InitializeBinArray(params) => {
            execute_initialize_bin_array(params, &program, transaction_config).await?;
        }
        DLMMCommand::InitializeBinArrayWithPriceRange(params) => {
            execute_initialize_bin_array_with_price_range(params, &program, transaction_config)
                .await?;
        }
        DLMMCommand::InitializeBinArrayWithBinRange(params) => {
            execute_initialize_bin_array_with_bin_range(params, &program, transaction_config)
                .await?;
        }
        DLMMCommand::InitializePositionWithPriceRange(params) => {
            execute_initialize_position_with_price_range(params, &program, transaction_config)
                .await?;
        }
        DLMMCommand::InitializePosition(params) => {
            execute_initialize_position(params, &program, transaction_config).await?;
        }
        DLMMCommand::AddLiquidity(params) => {
            execute_add_liquidity(params, &program, transaction_config, compute_unit_price_ix)
                .await?;
        }
        DLMMCommand::RemoveLiquidity(params) => {
            execute_remove_liquidity(params, &program, transaction_config, compute_unit_price_ix)
                .await?;
        }
        DLMMCommand::SwapExactIn(params) => {
            execute_swap(params, &program, transaction_config).await?;
        }

        DLMMCommand::ShowPair(params) => {
            execute_show_pair(params, &program).await?;
        }
        DLMMCommand::ShowPosition(params) => {
            execute_show_position(params, &program).await?;
        }
        DLMMCommand::ClaimReward(params) => {
            execute_claim_reward(params, &program, transaction_config, compute_unit_price_ix)
                .await?;
        }
        DLMMCommand::ClosePosition(params) => {
            execute_close_position(params, &program, transaction_config).await?;
        }
        DLMMCommand::ClaimFee(params) => {
            execute_claim_fee(params, &program, transaction_config, compute_unit_price_ix).await?;
        }
        DLMMCommand::IncreaseOracleLength(params) => {
            execute_increase_oracle_length(params, &program, transaction_config).await?;
        }
        DLMMCommand::ShowPresetParameter(params) => {
            execute_show_preset_parameters(params, &program).await?;
        }

        DLMMCommand::ListAllBinStep => {
            execute_list_all_bin_step(&program).await?;
        }
        DLMMCommand::SwapExactOut(params) => {
            execute_swap_exact_out(params, &program, transaction_config).await?;
        }
        DLMMCommand::SwapWithPriceImpact(params) => {
            execute_swap_with_price_impact(params, &program, transaction_config).await?;
        }
        DLMMCommand::InitializeCustomizablePermissionlessLbPair2(params) => {
            execute_initialize_customizable_permissionless_lb_pair2(
                params,
                &program,
                transaction_config,
                compute_unit_price_ix,
            )
            .await?;
        }
        DLMMCommand::InitializeCustomizablePermissionlessLbPair(params) => {
            execute_initialize_customizable_permissionless_lb_pair(
                params,
                &program,
                transaction_config,
                compute_unit_price_ix,
            )
            .await?;
        }
        DLMMCommand::SeedLiquidityByOperator(params) => {
            let mut retry_count = 0;
            while let Err(err) = execute_seed_liquidity_by_operator(
                params.clone(),
                &program,
                transaction_config,
                compute_unit_price_ix.clone(),
            )
            .await
            {
                println!("Error: {}", err);
                retry_count += 1;
                if retry_count >= params.max_retries {
                    println!("Exceeded max retries {}", params.max_retries);
                    break;
                }
                tokio::time::sleep(Duration::from_secs(16)).await;
            }
        }
        DLMMCommand::SeedLiquiditySingleBinByOperator(params) => {
            execute_seed_liquidity_single_bin_by_operator(
                params,
                &program,
                transaction_config,
                compute_unit_price_ix,
            )
            .await?;
        }
        DLMMCommand::GetAllPositionsForAnOwner(params) => {
            execute_get_all_positions(&program, params).await?;
        }
        DLMMCommand::SetPairStatusPermissionless(params) => {
            execute_set_pair_status_permissionless(params, &program, transaction_config).await?;
        }
        DLMMCommand::SyncPrice(params) => {
            execute_sync_price(params, &program, transaction_config, compute_unit_price_ix).await?;
        }
        DLMMCommand::PlaceLimitOrder(params) => {
            execute_place_limit_order(params, &program, transaction_config).await?;
        }
        DLMMCommand::CancelLimitOrder(params) => {
            execute_cancel_limit_order(params, &program, transaction_config).await?;
        }
        DLMMCommand::CloseLimitOrderIfEmpty(params) => {
            execute_close_limit_order_if_empty(params, &program, transaction_config).await?;
        }
        DLMMCommand::SetPermissionlessOperationBits(params) => {
            execute_set_permissionless_operation_bits(params, &program, transaction_config).await?;
        }
        DLMMCommand::GetLimitOrders(params) => {
            execute_get_limit_orders(params, &program).await?;
        }
        DLMMCommand::SetActivationPoint(params) => {
            execute_set_activation_point(params, &program, transaction_config).await?;
        }
        DLMMCommand::SetPreActivationSwapAddress(params) => {
            execute_set_pre_activation_swap_address(params, &program, transaction_config).await?;
        }
        DLMMCommand::SetPreActivationDuration(params) => {
            execute_set_pre_activation_duration(params, &program, transaction_config).await?;
        }
        DLMMCommand::ShowOperatorAccount(params) => {
            execute_show_operator_account(params, &program).await?;
        }
        DLMMCommand::InitializeBinArrayBitmapExtension(params) => {
            execute_initialize_bin_array_bitmap_extension(params, &program, transaction_config)
                .await?;
        }
        DLMMCommand::WithdrawIneligibleReward(params) => {
            execute_withdraw_ineligible_reward(params, &program, transaction_config).await?;
        }
        DLMMCommand::Admin(command) => match command {
            AdminCommand::InitializePermissionPair(params) => {
                execute_initialize_permission_lb_pair(params, &program, transaction_config).await?;
            }
            AdminCommand::SetPairStatus(params) => {
                execute_set_pair_status(params, &program, transaction_config).await?;
            }
            AdminCommand::RemoveLiquidityByPriceRange(params) => {
                execute_remove_liquidity_by_price_range(
                    params,
                    &program,
                    transaction_config,
                    compute_unit_price_ix,
                )
                .await?;
            }
            AdminCommand::ClosePresetParameter(params) => {
                execute_close_preset_parameter(params, &program, transaction_config).await?;
            }
            AdminCommand::InitializePresetParameter(params) => {
                execute_initialize_preset_parameter(params, &program, transaction_config).await?;
            }
            AdminCommand::InitializeTokenBadge(params) => {
                execute_initialize_token_badge(params, &program, transaction_config).await?;
            }
            AdminCommand::CreateOperatorAccount(params) => {
                execute_create_operator_account(params, &program, transaction_config).await?;
            }
            AdminCommand::CloseClaimProtocolFeeOperator(params) => {
                execute_close_claim_protocol_fee_operator(params, &program, transaction_config)
                    .await?;
            }
            AdminCommand::UpdateBaseFee(params) => {
                execute_update_base_fee(params, &program, transaction_config).await?;
            }
            AdminCommand::UpdateDynamicFeeParameters(params) => {
                execute_update_dynamic_fee_parameters(params, &program, transaction_config).await?;
            }
            AdminCommand::UpdateRewardFunder(params) => {
                execute_update_reward_funder(params, &program, transaction_config).await?;
            }
            AdminCommand::CloseOperatorAccount(params) => {
                execute_close_operator_account(params, &program, transaction_config).await?;
            }
            AdminCommand::CloseTokenBadge(params) => {
                execute_close_token_badge(params, &program, transaction_config).await?;
            }
        },
    };

    Ok(())
}
