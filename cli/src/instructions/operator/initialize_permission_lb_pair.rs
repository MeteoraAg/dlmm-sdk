use std::sync::Arc;

use crate::*;
use anchor_lang::AccountDeserialize;
use anchor_spl::token_interface::Mint;
use instructions::*;

#[derive(Debug, Parser)]
pub struct InitPermissionLbPairParameters {
    /// Bin step of the liquidity pair. It decide the bps when between bins.
    pub bin_step: u16,
    /// Token X mint of the liquidity pair. Eg: BTC. This should be the base token.
    pub token_mint_x: Pubkey,
    /// Token Y mint of the liquidity pair. Eg: USDC. This should be the quote token.
    pub token_mint_y: Pubkey,
    /// The initial price of the liquidity pair. Eg: 24123.12312412 USDC per 1 BTC.
    pub initial_price: f64,
    /// Base keypair path
    pub base_keypair_path: String,
    /// Base fee bps
    pub base_fee_bps: u16,
    /// Activation type: 0 slot, 1 timestamp.
    pub activation_type: u8,
    /// Token that fees are collected in: 0 input token only, 1 token Y only.
    #[clap(long, default_value_t = 0, value_parser = value_parser!(u8).range(0..=1))]
    pub collect_fee_mode: u8,
}

pub async fn execute_initialize_permission_lb_pair<C: Deref<Target = impl Signer> + Clone>(
    params: InitPermissionLbPairParameters,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<Pubkey> {
    let InitPermissionLbPairParameters {
        bin_step,
        token_mint_x,
        token_mint_y,
        initial_price,
        base_keypair_path,
        base_fee_bps,
        activation_type,
        collect_fee_mode,
    } = params;

    let base_keypair =
        Arc::new(read_keypair_file(base_keypair_path).expect("base keypair file not found"));

    let rpc_client = program.rpc();

    let mut accounts = rpc_client
        .get_multiple_accounts(&[token_mint_x, token_mint_y])
        .await?;

    let token_mint_base_account = accounts[0].take().context("token_mint_base not found")?;
    let token_mint_quote_account = accounts[1].take().context("token_mint_quote not found")?;

    let token_mint_base = Mint::try_deserialize(&mut token_mint_base_account.data.as_ref())?;
    let token_mint_quote = Mint::try_deserialize(&mut token_mint_quote_account.data.as_ref())?;

    let price_per_lamport = price_per_token_to_per_lamport(
        initial_price,
        token_mint_base.decimals,
        token_mint_quote.decimals,
    )
    .context("price_per_token_to_per_lamport overflow")?;

    let computed_active_id = get_id_from_price(bin_step, &price_per_lamport, Rounding::Up)
        .context("get_id_from_price overflow")?;

    let lb_pair =
        derive_permission_lb_pair_pda(base_keypair.pubkey(), token_mint_x, token_mint_y, bin_step);

    if program.rpc().get_account_data(&lb_pair).await.is_ok() {
        println!("LB pair {lb_pair} already exists");
        return Ok(lb_pair);
    }

    let reserve_x = derive_reserve_pda(token_mint_x, lb_pair);
    let reserve_y = derive_reserve_pda(token_mint_y, lb_pair);
    let oracle = derive_oracle_pda(lb_pair);

    let event_authority = derive_event_authority_pda();

    let token_badge_x = derive_token_badge_pda(token_mint_x);
    let token_badge_y = derive_token_badge_pda(token_mint_y);

    let accounts = rpc_client
        .get_multiple_accounts(&[token_badge_x, token_badge_y])
        .await?;

    let token_badge_x = accounts[0]
        .as_ref()
        .map(|_| token_badge_x)
        .or(Some(dlmm::ID));

    let token_badge_y = accounts[1]
        .as_ref()
        .map(|_| token_badge_y)
        .or(Some(dlmm::ID));

    let operator = derive_operator_pda(program.payer());

    let accounts = dlmm::client::accounts::InitializePermissionLbPair {
        base: base_keypair.pubkey(),
        lb_pair,
        bin_array_bitmap_extension: Some(new_pair_bitmap_extension(lb_pair, computed_active_id)?),
        token_mint_x,
        token_mint_y,
        reserve_x,
        reserve_y,
        oracle,
        payer: program.payer(),
        operator,
        signer: program.payer(),
        token_badge_x,
        token_badge_y,
        token_program_x: token_mint_base_account.owner,
        token_program_y: token_mint_quote_account.owner,
        system_program: anchor_lang::system_program::ID,
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let (base_factor, base_fee_power_factor) =
        compute_base_factor_from_fee_bps(bin_step, base_fee_bps)?;

    let data = dlmm::client::args::InitializePermissionLbPair {
        ix_data: InitPermissionPairIx {
            active_id: computed_active_id,
            bin_step,
            base_factor,
            base_fee_power_factor,
            activation_type,
            padding0: 0,
            concrete_function_type: 0,
            collect_fee_mode,
        },
    }
    .data();

    let init_pair_ix = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let request_builder = program.request();
    let signature = request_builder
        .instruction(init_pair_ix)
        .signer(base_keypair)
        .send_transaction(transaction_config)
        .await;

    println!("Initialize Permission LB pair {lb_pair}. Signature: {signature:#?}");

    signature?;

    println!("{lb_pair}");

    Ok(lb_pair)
}
