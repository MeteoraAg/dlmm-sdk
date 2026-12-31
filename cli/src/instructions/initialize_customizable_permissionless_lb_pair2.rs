use crate::*;
use anchor_lang::AccountDeserialize;
use anchor_spl::token_interface::Mint;
use instructions::*;

#[derive(Debug, Parser)]
pub struct InitCustomizablePermissionlessLbPair2Param {
    /// Token X address
    #[clap(long)]
    pub token_mint_x: Pubkey,
    /// Token Y address
    #[clap(long)]
    pub token_mint_y: Pubkey,
    /// Bin step
    #[clap(long)]
    pub bin_step: u16,
    /// Pool starting price
    #[clap(long)]
    pub initial_price: f64,
    /// Base fee rate
    #[clap(long)]
    pub base_fee_bps: u16,
    /// Pool activation (start trading) type. 0 = Slot based, 1 = Timestamp based
    #[clap(long)]
    pub activation_type: u8,
    /// Indicate whether the launch pool have alpha vault
    #[clap(long)]
    pub has_alpha_vault: bool,
    /// Initial price rounding
    #[clap(long)]
    pub selective_rounding: SelectiveRounding,
    /// Indicate whether the launch pool creator can enable/disable pool
    #[clap(long)]
    pub creator_pool_on_off_control: bool,
    /// Pool activation point. None = Now
    #[clap(long)]
    pub activation_point: Option<u64>,
    /// Token that fees are collected in: 0 input token only, 1 token Y only.
    #[clap(long, default_value_t = 0, value_parser = value_parser!(u8).range(0..=1))]
    pub collect_fee_mode: u8,
}

pub async fn execute_initialize_customizable_permissionless_lb_pair2<
    C: Deref<Target = impl Signer> + Clone,
>(
    params: InitCustomizablePermissionlessLbPair2Param,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<Pubkey> {
    let InitCustomizablePermissionlessLbPair2Param {
        bin_step,
        token_mint_x,
        token_mint_y,
        initial_price,
        base_fee_bps,
        activation_type,
        activation_point,
        has_alpha_vault,
        selective_rounding,
        creator_pool_on_off_control,
        collect_fee_mode,
    } = params;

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

    let computed_active_id = match selective_rounding {
        SelectiveRounding::None => get_precise_id_from_price(bin_step, &price_per_lamport)
            .context("fail to get exact bin id for the price"),
        SelectiveRounding::Down => get_id_from_price(bin_step, &price_per_lamport, Rounding::Down)
            .context("get_id_from_price overflow"),
        SelectiveRounding::Up => get_id_from_price(bin_step, &price_per_lamport, Rounding::Up)
            .context("get_id_from_price overflow"),
    }?;

    let lb_pair = derive_customizable_permissionless_lb_pair(token_mint_x, token_mint_y);

    if program.rpc().get_account_data(&lb_pair).await.is_ok() {
        println!("LB pair {lb_pair} already exists");
        return Ok(lb_pair);
    }

    let reserve_x = derive_reserve_pda(token_mint_x, lb_pair);
    let reserve_y = derive_reserve_pda(token_mint_y, lb_pair);
    let oracle = derive_oracle_pda(lb_pair);

    let event_authority = derive_event_authority_pda();

    let user_token_x =
        get_or_create_ata(program, transaction_config, token_mint_x, program.payer()).await?;

    let user_token_y =
        get_or_create_ata(program, transaction_config, token_mint_y, program.payer()).await?;

    let token_badge_x = derive_token_badge_pda(token_mint_x);
    let token_badge_y = derive_token_badge_pda(token_mint_y);

    accounts = rpc_client
        .get_multiple_accounts(&[token_badge_x, token_badge_y])
        .await?;

    let token_badge_x = accounts[0]
        .take()
        .filter(|account| account.owner == dlmm::ID)
        .map(|_| token_badge_x)
        .or(Some(dlmm::ID));
    let token_badge_y = accounts[1]
        .take()
        .filter(|account| account.owner == dlmm::ID)
        .map(|_| token_badge_y)
        .or(Some(dlmm::ID));

    let accounts = dlmm::client::accounts::InitializeCustomizablePermissionlessLbPair2 {
        lb_pair,
        bin_array_bitmap_extension: Some(new_pair_bitmap_extension(lb_pair, computed_active_id)?),
        reserve_x,
        reserve_y,
        token_mint_x,
        token_mint_y,
        oracle,
        funder: program.payer(),
        system_program: anchor_lang::system_program::ID,
        token_program_x: token_mint_base_account.owner,
        token_program_y: token_mint_quote_account.owner,
        token_badge_x,
        token_badge_y,
        event_authority,
        user_token_x,
        user_token_y,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let (base_factor, base_fee_power_factor) =
        compute_base_factor_from_fee_bps(bin_step, base_fee_bps)?;

    let data = dlmm::client::args::InitializeCustomizablePermissionlessLbPair2 {
        params: CustomizableParams {
            active_id: computed_active_id,
            bin_step,
            base_factor,
            activation_type,
            has_alpha_vault,
            activation_point,
            creator_pool_on_off_control,
            base_fee_power_factor,
            concrete_function_type: 0,
            collect_fee_mode,
            padding: [0u8; 60],
        },
    }
    .data();

    let init_pair_ix = Instruction {
        program_id: dlmm::ID,
        accounts,
        data,
    };

    let mut instructions = wrap_sol_proof(program.payer(), token_mint_x, user_token_x)?;
    instructions.extend(wrap_sol_proof(program.payer(), token_mint_y, user_token_y)?);
    instructions.push(init_pair_ix);

    let request_builder = instructions
        .into_iter()
        .fold(program.request(), |builder, ix| builder.instruction(ix));
    let signature = request_builder.send_transaction(transaction_config).await;

    println!("Initialize Customizable LB pair {lb_pair}. Signature: {signature:#?}");

    signature?;

    println!("{lb_pair}");

    Ok(lb_pair)
}
