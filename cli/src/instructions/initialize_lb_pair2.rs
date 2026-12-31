use crate::*;
use anchor_lang::AccountDeserialize;
use anchor_spl::token_interface::Mint;
use instructions::*;

#[derive(Debug, Parser)]
pub struct InitLbPair2Params {
    /// Preset parameter pubkey. Get the pubkey from list_all_binstep command.
    pub preset_parameter: Pubkey,
    /// Token X mint of the liquidity pair. Eg: BTC. This should be the base token.
    pub token_mint_x: Pubkey,
    /// Token Y mint of the liquidity pair. Eg: USDC. This should be the quote token.
    pub token_mint_y: Pubkey,
    /// The initial price of the liquidity pair. Eg: 24123.12312412 USDC per 1 BTC.
    pub initial_price: f64,
}

pub async fn execute_initialize_lb_pair2<C: Deref<Target = impl Signer> + Clone>(
    params: InitLbPair2Params,
    program: &Program<C>,
    transaction_config: TransactionConfig,
) -> Result<Pubkey> {
    let InitLbPair2Params {
        preset_parameter,
        token_mint_x,
        token_mint_y,
        initial_price,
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

    let preset_parameter_state: PresetParameter2 = rpc_client
        .get_account_and_deserialize(&preset_parameter, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await?;

    let bin_step = preset_parameter_state.bin_step;

    let computed_active_id = get_id_from_price(bin_step, &price_per_lamport, Rounding::Up)
        .context("get_id_from_price overflow")?;

    let lb_pair =
        derive_lb_pair_with_preset_parameter_key(preset_parameter, token_mint_x, token_mint_y);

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
        .filter(|account| account.owner == dlmm::ID)
        .map(|_| token_badge_x)
        .or(Some(dlmm::ID));

    let token_badge_y = accounts[1]
        .as_ref()
        .filter(|account| account.owner == dlmm::ID)
        .map(|_| token_badge_y)
        .or(Some(dlmm::ID));

    let accounts = dlmm::client::accounts::InitializeLbPair2 {
        lb_pair,
        bin_array_bitmap_extension: Some(new_pair_bitmap_extension(lb_pair, computed_active_id)?),
        reserve_x,
        reserve_y,
        token_mint_x,
        token_mint_y,
        oracle,
        funder: program.payer(),
        token_badge_x,
        token_badge_y,
        token_program_x: token_mint_base_account.owner,
        token_program_y: token_mint_quote_account.owner,
        preset_parameter,
        system_program: anchor_lang::system_program::ID,
        event_authority,
        program: dlmm::ID,
    }
    .to_account_metas(None);

    let data = dlmm::client::args::InitializeLbPair2 {
        params: InitializeLbPair2Params {
            active_id: computed_active_id,
            padding: [0u8; 96],
        },
    }
    .data();

    let init_pair_ix = Instruction {
        program_id: dlmm::ID,
        data,
        accounts,
    };

    let request_builder = program.request();

    let signature = request_builder
        .instruction(init_pair_ix)
        .send_transaction(transaction_config)
        .await;

    println!("Initialize LB pair2 {lb_pair}. Signature: {signature:#?}");

    signature?;

    Ok(lb_pair)
}
