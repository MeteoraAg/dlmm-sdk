use std::{collections::HashMap, ops::Index, sync::Arc};

use crate::*;
use anchor_lang::{prelude::Clock, AccountDeserialize};
use anchor_spl::{
    associated_token::{
        get_associated_token_address_with_program_id,
        spl_associated_token_account::instruction::create_associated_token_account_idempotent,
    },
    token_interface::{spl_token_2022::instruction::transfer_checked, Mint, TokenAccount},
};

use futures_util::future::try_join_all;

pub fn to_wei_amount(amount: u64, decimal: u8) -> Result<u64> {
    let wei_amount = amount
        .checked_mul(10u64.pow(decimal.into()))
        .context("to_wei_amount overflow")?;

    Ok(wei_amount)
}

pub fn convert_min_max_ui_price_to_min_max_bin_id(
    bin_step: u16,
    min_price: f64,
    max_price: f64,
    base_token_decimal: u8,
    quote_token_decimal: u8,
) -> Result<(i32, i32)> {
    let min_price_per_lamport =
        price_per_token_to_per_lamport(min_price, base_token_decimal, quote_token_decimal)
            .context("price_per_token_to_per_lamport overflow")?;

    let min_active_id = get_id_from_price(bin_step, &min_price_per_lamport, Rounding::Up)
        .context("get_id_from_price overflow")?;

    let max_price_per_lamport =
        price_per_token_to_per_lamport(max_price, base_token_decimal, quote_token_decimal)
            .context("price_per_token_to_per_lamport overflow")?;

    let max_active_id = get_id_from_price(bin_step, &max_price_per_lamport, Rounding::Up)
        .context("get_id_from_price overflow")?;

    Ok((min_active_id, max_active_id))
}

fn get_base(bin_step: u16) -> f64 {
    1.0 + bin_step as f64 / 10_000.0
}

pub fn get_ui_price_from_id(
    bin_step: u16,
    bin_id: i32,
    base_token_decimal: i32,
    quote_token_decimal: i32,
) -> f64 {
    let base = get_base(bin_step);
    base.powi(bin_id) * 10.0f64.powi(base_token_decimal - quote_token_decimal)
}

pub fn get_number_of_position_required_to_cover_range(
    min_bin_id: i32,
    max_bin_id: i32,
) -> Result<i32> {
    let bin_delta = max_bin_id
        .checked_sub(min_bin_id)
        .context("bin_delta overflow")?;
    let mut position_required = bin_delta
        .checked_div(DEFAULT_BIN_PER_POSITION as i32)
        .context("position_required overflow")?;
    let rem = bin_delta % DEFAULT_BIN_PER_POSITION as i32;

    if rem > 0 {
        position_required += 1;
    }

    Ok(position_required)
}

fn find_optimum_decompress_multiplier(
    bins_amount: &HashMap<i32, u64>,
    decimals: u8,
) -> Result<u64> {
    let mut multiplier = 10u64.pow(decimals.into());

    while multiplier != 0 {
        if bins_amount.values().all(|amount| *amount >= multiplier) {
            return Ok(multiplier);
        }

        multiplier /= 10;
    }

    Err(anyhow!("Couldn't find optimum multiplier"))
}

fn get_bin_liquidity(amount: u64, bin_id: i32, bin_step: u16) -> Result<u128> {
    u128::from(amount)
        .checked_mul(get_price_from_id(bin_id, bin_step)?)
        .context("overflow")
}

struct CompressionResult {
    compressed_bin_amount: HashMap<i32, u32>,
    compression_loss: u64,
}

fn compress_bin_amount(
    bins_amount: HashMap<i32, u64>,
    multiplier: u64,
) -> Result<CompressionResult> {
    let mut compressed_bin_amount = HashMap::new();

    let mut compression_loss = 0u64;

    for (bin_id, amount) in bins_amount.into_iter() {
        let compressed_amount: u32 = amount
            .checked_div(multiplier)
            .context("overflow")?
            .try_into()
            .context("compressed fail")?;
        compressed_bin_amount.insert(bin_id, compressed_amount);

        let loss = amount
            .checked_sub(
                u64::from(compressed_amount)
                    .checked_mul(multiplier)
                    .context("overflow")?,
            )
            .context("overflow")?;

        compression_loss = compression_loss.checked_add(loss).context("overflow")?;
    }

    Ok(CompressionResult {
        compressed_bin_amount,
        compression_loss,
    })
}

#[derive(Debug, Parser, Clone)]
pub struct SeedLiquidityByOperatorParameters {
    /// Address of the pair
    #[clap(long)]
    pub lb_pair: Pubkey,
    /// Base position path
    #[clap(long)]
    pub base_position_path: String,
    /// Amount of x
    #[clap(long)]
    pub amount: u64,
    /// Min price
    #[clap(long)]
    pub min_price: f64,
    /// Max price
    #[clap(long)]
    pub max_price: f64,
    /// Base pubkey
    #[clap(long)]
    pub base_pubkey: Pubkey,
    /// Curvature
    #[clap(long)]
    pub curvature: f64,
    /// position owner
    #[clap(long)]
    pub position_owner: Pubkey,
    /// fee owner
    #[clap(long)]
    pub fee_owner: Pubkey,
    /// lock release point
    #[clap(long)]
    pub lock_release_point: u64,
    /// Max retries
    #[clap(long)]
    pub max_retries: u16,
    /// Fail if a bin's deposit is below the program's minimum liquidity, instead of depositing it into the last bin
    #[clap(long)]
    pub fail_on_bin_below_minimum_liquidity: bool,
}

pub async fn execute_seed_liquidity_by_operator<C: Deref<Target = impl Signer> + Clone>(
    params: SeedLiquidityByOperatorParameters,
    program: &Program<C>,
    transaction_config: RpcSendTransactionConfig,
    compute_unit_price: Option<Instruction>,
) -> Result<()> {
    let SeedLiquidityByOperatorParameters {
        lb_pair,
        base_position_path,
        amount,
        min_price,
        max_price,
        base_pubkey,
        curvature,
        position_owner,
        fee_owner,
        lock_release_point,
        fail_on_bin_below_minimum_liquidity,
        ..
    } = params;

    let position_base_kp = Arc::new(
        read_keypair_file(base_position_path.clone())
            .expect("position base keypair file not found"),
    );

    assert!(
        position_base_kp.pubkey() == base_pubkey,
        "base_pubkey mismatch"
    );

    let rpc_client = program.rpc();

    let k = 1.0 / curvature;

    let lb_pair_state: LbPair = rpc_client
        .get_account_and_deserialize(&lb_pair, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let bin_step = lb_pair_state.bin_step;

    let mut bitmap_extension = derive_bin_array_bitmap_extension(lb_pair);

    let mut accounts = rpc_client
        .get_multiple_accounts(&[
            lb_pair_state.token_x_mint,
            lb_pair_state.token_y_mint,
            solana_sdk_ids::sysvar::clock::ID,
            bitmap_extension,
        ])
        .await?;

    let token_mint_base_account = accounts[0].take().context("token_mint_base not found")?;
    let token_mint_quote_account = accounts[1].take().context("token_mint_quote not found")?;
    let clock_account = accounts[2].take().context("clock not found")?;
    let bitmap_extension_account = accounts[3].take();

    let token_mint_base = Mint::try_deserialize(&mut token_mint_base_account.data.as_ref())?;
    let token_mint_quote = Mint::try_deserialize(&mut token_mint_quote_account.data.as_ref())?;
    let clock = bincode::deserialize::<Clock>(&clock_account.data)?;

    let fund_amount = to_wei_amount(amount, token_mint_base.decimals)?;

    let (min_bin_id, max_bin_id) = convert_min_max_ui_price_to_min_max_bin_id(
        bin_step,
        min_price,
        max_price,
        token_mint_base.decimals,
        token_mint_quote.decimals,
    )?;

    let actual_min_price = get_ui_price_from_id(
        bin_step,
        min_bin_id,
        token_mint_base.decimals.into(),
        token_mint_quote.decimals.into(),
    );
    let actual_max_price = get_ui_price_from_id(
        bin_step,
        max_bin_id,
        token_mint_base.decimals.into(),
        token_mint_quote.decimals.into(),
    );

    let position_number = get_number_of_position_required_to_cover_range(min_bin_id, max_bin_id)?;

    println!("Start seed. Min price: {} Max price: {} Actual min price: {} Actual max price: {} Min bin id: {} Max bin id: {} Position: {}", min_price, max_price, actual_min_price, actual_max_price, min_bin_id, max_bin_id, position_number);

    assert!(min_bin_id < max_bin_id, "Invalid price range");

    let bins_amount = generate_amount_for_bins(
        bin_step,
        min_bin_id,
        max_bin_id,
        actual_min_price,
        actual_max_price,
        token_mint_base.decimals,
        token_mint_quote.decimals,
        fund_amount,
        k,
    );

    let bins_amount_map: HashMap<i32, u64> = bins_amount
        .iter()
        .map(|(bin_id, amount_x)| (*bin_id, *amount_x))
        .collect();

    let decompress_multiplier =
        find_optimum_decompress_multiplier(&bins_amount_map, token_mint_base.decimals)?;

    let CompressionResult {
        mut compressed_bin_amount,
        mut compression_loss,
    } = compress_bin_amount(bins_amount_map, decompress_multiplier)?;

    // The program rejects a bin deposit below the minimum liquidity. Unless told to fail, it joins the leftover in the last bin
    for (bin_id, compressed) in compressed_bin_amount.iter_mut() {
        let amount = u64::from(*compressed)
            .checked_mul(decompress_multiplier)
            .context("overflow")?;

        if get_bin_liquidity(amount, *bin_id, bin_step)? < dlmm::constants::MINIMUM_LIQUIDITY {
            assert!(
                !fail_on_bin_below_minimum_liquidity,
                "Deposit of bin {} is below the minimum liquidity",
                bin_id
            );
            compression_loss = compression_loss.checked_add(amount).context("overflow")?;
            *compressed = 0;
        }
    }

    let last_bin_id = max_bin_id - 1;
    let last_bin_amount = u64::from(
        *compressed_bin_amount
            .get(&last_bin_id)
            .context("Missing bin amount to deposit")?,
    )
    .checked_mul(decompress_multiplier)
    .context("overflow")?
    .checked_add(compression_loss)
    .context("overflow")?;

    assert!(
        compression_loss == 0
            || get_bin_liquidity(last_bin_amount, last_bin_id, bin_step)?
                >= dlmm::constants::MINIMUM_LIQUIDITY,
        "The amount left for the last bin is below the minimum liquidity"
    );

    let width = DEFAULT_BIN_PER_POSITION as i32;

    let mut token_account_and_bitmap_ext_and_token_prove_setup_ixs = vec![];
    let mut position_and_bin_array_setup_ixs = vec![];
    let mut liquidity_setup_ixs = vec![];

    let event_authority = derive_event_authority_pda();
    let seeder = program.payer();

    let token_mint_base_owner = token_mint_base_account.owner;
    let token_mint_quote_owner = token_mint_quote_account.owner;

    let seeder_token_x = get_associated_token_address_with_program_id(
        &seeder,
        &lb_pair_state.token_x_mint,
        &token_mint_base_owner,
    );

    let seeder_token_y = get_associated_token_address_with_program_id(
        &seeder,
        &lb_pair_state.token_y_mint,
        &token_mint_quote_owner,
    );

    let owner_token_x = get_associated_token_address_with_program_id(
        &position_owner,
        &lb_pair_state.token_x_mint,
        &token_mint_base_owner,
    );

    let accounts = rpc_client
        .get_multiple_accounts(&[seeder_token_x, seeder_token_y, owner_token_x])
        .await?;

    let seeder_token_x_account = accounts.index(0);
    if seeder_token_x_account.is_none() {
        token_account_and_bitmap_ext_and_token_prove_setup_ixs.push(
            create_associated_token_account_idempotent(
                &seeder,
                &seeder,
                &lb_pair_state.token_x_mint,
                &token_mint_base_owner,
            ),
        );
    }

    let seeder_token_y_account = accounts.index(1);
    if seeder_token_y_account.is_none() {
        token_account_and_bitmap_ext_and_token_prove_setup_ixs.push(
            create_associated_token_account_idempotent(
                &seeder,
                &seeder,
                &lb_pair_state.token_y_mint,
                &token_mint_quote_owner,
            ),
        );
    }

    let owner_token_x_account = accounts.index(2);
    let mut require_token_prove = false;

    if owner_token_x_account.is_none() {
        require_token_prove = true;
    } else if let Some(account) = owner_token_x_account.to_owned() {
        let owner_token_x_state = TokenAccount::try_deserialize(&mut account.data.as_slice())?;
        require_token_prove = owner_token_x_state.amount == 0;
    }

    if require_token_prove {
        token_account_and_bitmap_ext_and_token_prove_setup_ixs.push(
            create_associated_token_account_idempotent(
                &seeder,
                &position_owner,
                &lb_pair_state.token_x_mint,
                &token_mint_base_owner,
            ),
        );

        let prove_amount =
            calculate_transfer_fee_included_amount(&token_mint_base_account.data, clock.epoch, 1)?
                .amount;

        let mut transfer_ix = transfer_checked(
            &token_mint_base_owner,
            &seeder_token_x,
            &lb_pair_state.token_x_mint,
            &owner_token_x,
            &seeder,
            &[],
            prove_amount,
            token_mint_base.decimals,
        )?;

        transfer_ix.accounts.extend(
            fetch_transfer_hook_accounts(
                &rpc_client,
                lb_pair_state.token_x_mint,
                TransferHookContext {
                    source: seeder_token_x,
                    destination: owner_token_x,
                    authority: seeder,
                    amount: prove_amount,
                },
            )
            .await?,
        );

        token_account_and_bitmap_ext_and_token_prove_setup_ixs.push(transfer_ix);
    }

    let lower_bin_array_index = BinArray::bin_id_to_bin_array_index(min_bin_id)?;
    let upper_bin_array_index = BinArray::bin_id_to_bin_array_index(max_bin_id - 1)?;

    let overflow_internal_bitmap_range = lb_pair_state
        .is_overflow_default_bin_array_bitmap(upper_bin_array_index)
        || lb_pair_state.is_overflow_default_bin_array_bitmap(lower_bin_array_index);

    if overflow_internal_bitmap_range && bitmap_extension_account.is_none() {
        let accounts = dlmm::client::accounts::InitializeBinArrayBitmapExtension {
            lb_pair,
            bin_array_bitmap_extension: bitmap_extension,
            funder: seeder,
            system_program: anchor_lang::system_program::ID,
            rent: solana_sdk_ids::sysvar::rent::ID,
        }
        .to_account_metas(None);

        let ix_data = dlmm::client::args::InitializeBinArrayBitmapExtension {}.data();

        let init_bitmap_ext_ix = Instruction {
            program_id: dlmm::ID,
            accounts,
            data: ix_data,
        };

        token_account_and_bitmap_ext_and_token_prove_setup_ixs.push(init_bitmap_ext_ix);
    } else {
        bitmap_extension = dlmm::ID;
    }

    for i in 0..position_number {
        let lower_bin_id = min_bin_id + (DEFAULT_BIN_PER_POSITION as i32 * i);
        let upper_bin_id = lower_bin_id + DEFAULT_BIN_PER_POSITION as i32 - 1;
        let upper_bin_id = std::cmp::min(upper_bin_id, max_bin_id - 1);

        let mut instructions = vec![];

        let position = derive_position_pda(lb_pair, position_base_kp.pubkey(), lower_bin_id, width);

        let bin_array_indexes =
            BinArray::get_bin_array_indexes_coverage(lower_bin_id, upper_bin_id)?;

        let keys: Vec<_> = [position]
            .into_iter()
            .chain(
                bin_array_indexes
                    .iter()
                    .map(|&index| derive_bin_array_pda(lb_pair, index.into())),
            )
            .collect();

        let accounts = rpc_client.get_multiple_accounts(&keys).await?;

        let position_account = accounts.index(0).to_owned();
        if position_account.is_none() {
            let account = dlmm::client::accounts::InitializePositionByOperator {
                position,
                payer: seeder,
                base: position_base_kp.pubkey(),
                lb_pair,
                owner: position_owner,
                operator: seeder,
                operator_token_x: seeder_token_x,
                owner_token_x,
                system_program: anchor_lang::system_program::ID,
                event_authority,
                program: dlmm::ID,
            }
            .to_account_metas(None);

            let ix_data = dlmm::client::args::InitializePositionByOperator {
                lower_bin_id,
                width,
                fee_owner,
                lock_release_point,
            }
            .data();

            let init_position_ix = Instruction {
                program_id: dlmm::ID,
                accounts: account.to_vec(),
                data: ix_data,
            };

            instructions.push(init_position_ix);
        }

        let bin_array_account = &accounts[1..];

        for (account, index) in bin_array_account.iter().zip(bin_array_indexes) {
            if account.is_none() {
                let bin_array = derive_bin_array_pda(lb_pair, index.into());
                let accounts = dlmm::client::accounts::InitializeBinArray {
                    bin_array,
                    lb_pair,
                    funder: seeder,
                    system_program: anchor_lang::system_program::ID,
                }
                .to_account_metas(None);

                let ix_data = dlmm::client::args::InitializeBinArray {
                    index: index.into(),
                }
                .data();

                let init_bin_array_ix = Instruction {
                    program_id: dlmm::ID,
                    accounts,
                    data: ix_data,
                };

                instructions.push(init_bin_array_ix);
            }
        }

        if !instructions.is_empty() {
            if let Some(cu_price_ix) = compute_unit_price.clone() {
                instructions.push(cu_price_ix);
            }

            position_and_bin_array_setup_ixs
                .push((instructions.clone(), position_account.is_none()));
        }

        instructions.clear();

        let position_deposited = position_account
            .and_then(|account| {
                let state: PositionV2 = pod_read_unaligned_skip_disc(&account.data).ok()?;
                Some(state.liquidity_shares.iter().any(|share| *share > 0))
            })
            .unwrap_or(false);

        if !position_deposited {
            let mut bins = vec![];

            for bin_id in lower_bin_id..=upper_bin_id {
                let amount = *compressed_bin_amount
                    .get(&bin_id)
                    .context("Missing bin amount to deposit")?;

                if amount != 0 {
                    bins.push(CompressedBinDepositAmount { bin_id, amount });
                }
            }

            if let (Some(first_bin), Some(last_bin)) = (bins.first(), bins.last()) {
                let bin_array_account_metas = BinArray::get_bin_array_account_metas_coverage(
                    first_bin.bin_id,
                    last_bin.bin_id,
                    lb_pair,
                )?;

                let deposit_amount = bins
                    .iter()
                    .map(|bin| u64::from(bin.amount) * decompress_multiplier)
                    .sum();
                let hooks = TransferHookAccounts {
                    transfer_hook_x: fetch_transfer_hook_accounts(
                        &rpc_client,
                        lb_pair_state.token_x_mint,
                        TransferHookContext {
                            source: seeder_token_x,
                            destination: lb_pair_state.reserve_x,
                            authority: seeder,
                            amount: deposit_amount,
                        },
                    )
                    .await?,
                    ..Default::default()
                };
                let (remaining_accounts_info, transfer_hook_accounts) =
                    remaining_accounts_from_hooks(&hooks)?;

                let ix_data = dlmm::client::args::AddLiquidityOneSidePrecise2 {
                    liquidity_parameter: AddLiquiditySingleSidePreciseParameter2 {
                        bins,
                        decompress_multiplier,
                        max_amount: u64::MAX,
                    },
                    remaining_accounts_info,
                }
                .data();

                let accounts = dlmm::client::accounts::AddLiquidityOneSidePrecise2 {
                    position,
                    lb_pair,
                    bin_array_bitmap_extension: Some(bitmap_extension),
                    user_token: seeder_token_x,
                    reserve: lb_pair_state.reserve_x,
                    token_mint: lb_pair_state.token_x_mint,
                    sender: program.payer(),
                    token_program: token_mint_base_owner,
                    event_authority,
                    program: dlmm::ID,
                }
                .to_account_metas(None);

                let mut accounts = accounts.to_vec();
                accounts.extend(transfer_hook_accounts);
                accounts.extend_from_slice(&bin_array_account_metas);

                let add_liquidity_ix = Instruction {
                    program_id: dlmm::ID,
                    accounts,
                    data: ix_data,
                };

                if instructions.is_empty() {
                    if let Some(cu_price_ix) = compute_unit_price.clone() {
                        instructions.push(cu_price_ix);
                    }
                    instructions.push(ComputeBudgetInstruction::set_compute_unit_limit(800_000));
                }

                instructions.push(add_liquidity_ix);
            }

            // Last position
            if i + 1 == position_number && compression_loss > 0 {
                let loss_includes_transfer_fee = calculate_transfer_fee_included_amount(
                    &token_mint_base_account.data,
                    clock.epoch,
                    compression_loss,
                )?
                .amount;

                let bin_array_account_metas = BinArray::get_bin_array_account_metas_coverage(
                    upper_bin_id,
                    upper_bin_id,
                    lb_pair,
                )?;

                let (remaining_accounts_info, transfer_hook_accounts) = fetch_pair_transfer_hooks(
                    &rpc_client,
                    &lb_pair_state,
                    TransferHookContext {
                        source: seeder_token_x,
                        destination: lb_pair_state.reserve_x,
                        authority: seeder,
                        amount: loss_includes_transfer_fee,
                    },
                    TransferHookContext {
                        source: seeder_token_y,
                        destination: lb_pair_state.reserve_y,
                        authority: seeder,
                        amount: 0,
                    },
                )
                .await?;

                let ix_data = dlmm::client::args::AddLiquidity2 {
                    liquidity_parameter: LiquidityParameter {
                        amount_x: loss_includes_transfer_fee,
                        amount_y: 0,
                        bin_liquidity_dist: vec![BinLiquidityDistribution {
                            bin_id: upper_bin_id,
                            distribution_x: BASIS_POINT_MAX,
                            distribution_y: BASIS_POINT_MAX,
                        }],
                    },
                    remaining_accounts_info,
                }
                .data();

                let accounts = dlmm::client::accounts::AddLiquidity2 {
                    position,
                    lb_pair,
                    bin_array_bitmap_extension: Some(bitmap_extension),
                    user_token_x: seeder_token_x,
                    user_token_y: seeder_token_y,
                    reserve_x: lb_pair_state.reserve_x,
                    reserve_y: lb_pair_state.reserve_y,
                    token_x_mint: lb_pair_state.token_x_mint,
                    token_y_mint: lb_pair_state.token_y_mint,
                    token_x_program: token_mint_base_owner,
                    token_y_program: token_mint_quote_owner,
                    sender: program.payer(),
                    event_authority,
                    program: dlmm::ID,
                }
                .to_account_metas(None);

                let mut accounts = accounts.to_vec();
                accounts.extend(transfer_hook_accounts);
                accounts.extend_from_slice(&bin_array_account_metas);

                let add_liquidity_ix = Instruction {
                    program_id: dlmm::ID,
                    accounts,
                    data: ix_data,
                };

                if instructions.is_empty() {
                    if let Some(cu_price_ix) = compute_unit_price.clone() {
                        instructions.push(cu_price_ix);
                    }

                    instructions.push(ComputeBudgetInstruction::set_compute_unit_limit(800_000));
                }

                instructions.push(add_liquidity_ix);
            }

            if !instructions.is_empty() {
                liquidity_setup_ixs.push(instructions);
            }
        }
    }

    println!("Init token account, bitmap extension and transfer token prove if necessary");
    if !token_account_and_bitmap_ext_and_token_prove_setup_ixs.is_empty() {
        let mut builder = program.request();

        for ix in token_account_and_bitmap_ext_and_token_prove_setup_ixs {
            builder = builder.instruction(ix);
        }

        let signature = builder
            .send_with_spinner_and_config(transaction_config)
            .await;

        println!("{:#?}", signature);
        signature?;
    }
    println!("Init token account, bitmap extension and transfer token prove if necessary - DONE");

    println!("Setup position and bin arrays if necessary");
    if !position_and_bin_array_setup_ixs.is_empty() {
        let mut futures = vec![];

        for (ixs, initializes_position) in position_and_bin_array_setup_ixs {
            let mut builder = program.request();

            if initializes_position {
                builder = builder.signer(position_base_kp.clone());
            }

            for ix in ixs {
                builder = builder.instruction(ix);
            }

            futures.push(async move {
                builder
                    .send_with_spinner_and_config(transaction_config)
                    .await
            });
        }

        let result = try_join_all(futures).await;
        println!("{:#?}", result);
        result?;
    }
    println!("Setup position and bin arrays if necessary - DONE");

    println!("Seed liquidity");
    if !liquidity_setup_ixs.is_empty() {
        let mut futures = vec![];
        for ixs in liquidity_setup_ixs {
            let mut builder = program.request();

            for ix in ixs {
                builder = builder.instruction(ix);
            }

            futures.push(async move {
                builder
                    .send_with_spinner_and_config(transaction_config)
                    .await
            });
        }

        let result = try_join_all(futures).await;
        println!("{:#?}", result);
        result?;
    }
    println!("Seed liquidity - DONE");

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn get_bin_deposit_amount(
    amount: u64,
    bin_step: u16,
    bin_id: i32,
    base_token_decimal: u8,
    quote_token_decimal: u8,
    min_price: f64,
    max_price: f64,
    k: f64,
) -> u64 {
    let c1 = get_c(
        amount,
        bin_step,
        bin_id + 1,
        base_token_decimal,
        quote_token_decimal,
        min_price,
        max_price,
        k,
    );

    let c0 = get_c(
        amount,
        bin_step,
        bin_id,
        base_token_decimal,
        quote_token_decimal,
        min_price,
        max_price,
        k,
    );

    assert!(c1 > c0);

    c1 - c0
}

// c(p) = 5 * 10^8 ((p - 0.1)/0.7) ^ 1.25, where P = ui price
// c(p) = 5 * 10^8 ((p - min_price)/(max_price - min_price)) ^ 1.25
#[allow(clippy::too_many_arguments)]
fn get_c(
    amount: u64,
    bin_step: u16,
    bin_id: i32,
    base_token_decimal: u8,
    quote_token_decimal: u8,
    min_price: f64,
    max_price: f64,
    k: f64,
) -> u64 {
    let price_per_lamport = (1.0 + bin_step as f64 / 10000.0).powi(bin_id);

    let current_price =
        price_per_lamport * 10.0f64.powi(base_token_decimal as i32 - quote_token_decimal as i32);

    let price_range = max_price - min_price;
    let current_price_delta_from_min = current_price - min_price;

    let c = amount as f64 * ((current_price_delta_from_min / price_range).powf(k));
    c as u64
}

#[allow(clippy::too_many_arguments)]
pub fn generate_amount_for_bins(
    bin_step: u16,
    min_bin_id: i32,
    max_bin_id: i32,
    min_price: f64,
    max_price: f64,
    base_token_decimal: u8,
    quote_token_decimal: u8,
    amount: u64,
    k: f64,
) -> Vec<(i32, u64)> {
    let mut total_amount = 0;
    let mut bin_amounts = vec![];

    // Last bin is purposely no included because for the last bin, c(last_bin +1) - c(last_bin) will > fund amount
    for bin_id in min_bin_id..max_bin_id {
        let bin_amount = get_bin_deposit_amount(
            amount,
            bin_step,
            bin_id,
            base_token_decimal,
            quote_token_decimal,
            min_price,
            max_price,
            k,
        );

        bin_amounts.push((bin_id, bin_amount));

        total_amount += bin_amount;
    }

    assert_eq!(
        total_amount, amount,
        "Amount distributed to bins not equals to funding amount"
    );

    bin_amounts
}
