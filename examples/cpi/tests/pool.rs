mod common;

use anchor_lang::{prelude::*, Discriminator};
use common::*;
use cpi_example::{
    accounts,
    dlmm::{
        self,
        accounts::{BinArray, BinArrayBitmapExtension, PresetParameter2},
        constants::{BIN_ARRAY, BIN_ARRAY_BITMAP_SEED, ORACLE},
        types::{CustomizableParams, InitializeLbPair2Params},
    },
    instruction,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn creates_a_pool_from_a_preset_and_prepares_its_accounts() {
    let mut market = Market::new();
    let funder = market.funded_wallet(0);
    let mint_x = market.create_mint(anchor_spl::token::ID);
    let mint_y = market.create_mint(anchor_spl::token::ID);
    let preset_parameter = set_preset_parameter(&mut market);
    let lb_pair = dlmm_pda(&[
        preset_parameter.as_ref(),
        mint_x.min(mint_y).as_ref(),
        mint_x.max(mint_y).as_ref(),
    ]);
    let oracle = dlmm_pda(&[ORACLE, lb_pair.as_ref()]);

    let initialize_pool = cpi(
        accounts::InitializeLbPair2 {
            lb_pair,
            bin_array_bitmap_extension: None,
            token_mint_x: mint_x,
            token_mint_y: mint_y,
            reserve_x: dlmm_pda(&[lb_pair.as_ref(), mint_x.as_ref()]),
            reserve_y: dlmm_pda(&[lb_pair.as_ref(), mint_y.as_ref()]),
            oracle,
            preset_parameter,
            funder: funder.pubkey(),
            token_badge_x: None,
            token_badge_y: None,
            token_program_x: anchor_spl::token::ID,
            token_program_y: anchor_spl::token::ID,
            system_program: System::id(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::InitializeLbPair2 {
            params: InitializeLbPair2Params {
                active_id: 5,
                padding: [0; 96],
            },
        },
        Vec::new(),
    );
    market.send(initialize_pool, &[&funder]).unwrap();
    market.lb_pair = lb_pair;
    let pool = market.pool();
    assert_eq!((pool.active_id, pool.bin_step), (5, 100));
    assert_eq!((pool.token_x_mint, pool.token_y_mint), (mint_x, mint_y));
    assert_eq!(pool.creator, funder.pubkey());

    let bin_array_bitmap_extension = dlmm_pda(&[BIN_ARRAY_BITMAP_SEED, lb_pair.as_ref()]);
    let initialize_extension = cpi(
        accounts::InitializeBinArrayBitmapExtension {
            lb_pair,
            bin_array_bitmap_extension,
            funder: funder.pubkey(),
            system_program: System::id(),
            rent: RENT_SYSVAR,
            dlmm_program: dlmm::ID,
        },
        instruction::InitializeBinArrayBitmapExtension {},
        Vec::new(),
    );
    market.send(initialize_extension, &[&funder]).unwrap();
    let data = market
        .svm
        .get_account(&bin_array_bitmap_extension)
        .unwrap()
        .data;
    assert_eq!(&data[..8], BinArrayBitmapExtension::DISCRIMINATOR);
    assert_eq!(&data[8..40], lb_pair.as_ref());

    let initialize_bin_array = market.initialize_bin_array(&funder.pubkey(), 0);
    market.send(initialize_bin_array, &[&funder]).unwrap();
    let bin_array = dlmm_pda(&[BIN_ARRAY, lb_pair.as_ref(), &0_i64.to_le_bytes()]);
    let bin_array: BinArray = market.read(&bin_array);
    assert_eq!((bin_array.index, bin_array.lb_pair), (0, lb_pair));

    let length = market.svm.get_account(&oracle).unwrap().data.len();
    let increase_oracle_length = cpi(
        accounts::IncreaseOracleLength {
            oracle,
            funder: funder.pubkey(),
            system_program: System::id(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::IncreaseOracleLength { length_to_add: 10 },
        Vec::new(),
    );
    market.send(increase_oracle_length, &[&funder]).unwrap();
    assert!(market.svm.get_account(&oracle).unwrap().data.len() > length);

    // The pool has no liquidity, so anyone can move its price.
    let go_to_a_bin = cpi(
        accounts::GoToABin {
            lb_pair,
            bin_array_bitmap_extension: None,
            from_bin_array: None,
            to_bin_array: None,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::GoToABin { bin_id: 100 },
        Vec::new(),
    );
    market.send(go_to_a_bin, &[&funder]).unwrap();
    assert_eq!(market.pool().active_id, 100);
}

#[test]
fn the_creator_turns_a_customizable_pool_off_and_on() {
    let mut market = Market::new();
    let creator = market.funded_wallet(TOKENS);
    // A second pool, whose activation is still ahead and whose creator can turn it off.
    let activation_point = market.svm.get_sysvar::<Clock>().slot + 100;
    market.open_pool(
        &creator,
        CustomizableParams {
            activation_point: Some(activation_point),
            creator_pool_on_off_control: true,
            ..pool_params()
        },
    );
    assert_eq!(market.pool().creator, creator.pubkey());

    // A pool starts enabled (0).
    assert_eq!(market.pool().status, 0);
    for status in [1, 0] {
        let set_status = cpi(
            accounts::SetPairStatusPermissionless {
                lb_pair: market.lb_pair,
                signer: creator.pubkey(),
                dlmm_program: dlmm::ID,
            },
            instruction::SetPairStatusPermissionless { status },
            Vec::new(),
        );
        market.send(set_status, &[&creator]).unwrap();
        assert_eq!(market.pool().status, status);
    }
}

/// A preset parameter with a bin step of 1% and a base fee of 1%. Only an operator of DLMM can
/// create one, so the test writes the account itself.
fn set_preset_parameter(market: &mut Market) -> Pubkey {
    let address = Keypair::new().pubkey();
    let mut preset: PresetParameter2 = bytemuck::Zeroable::zeroed();
    preset.bin_step = 100;
    preset.base_factor = 10_000;
    preset.filter_period = 30;
    preset.decay_period = 600;
    preset.reduction_factor = 5_000;
    preset.protocol_share = 500;
    market.set_dlmm_account(
        address,
        [PresetParameter2::DISCRIMINATOR, bytemuck::bytes_of(&preset)].concat(),
    );
    address
}
