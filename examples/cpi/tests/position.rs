mod common;

use anchor_lang::prelude::*;
use common::*;
use cpi_example::{
    accounts,
    dlmm::{self, accounts::PositionV2, constants::POSITION, types::CustomizableParams},
    instruction,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

const LOWER_SIDE: u8 = 0;
const UPPER_SIDE: u8 = 1;

#[test]
fn creates_resizes_configures_and_closes_a_position() {
    let mut market = Market::new();
    let owner = market.funded_wallet(0);
    let base = Keypair::new();
    let position = dlmm_pda(&[
        POSITION,
        market.lb_pair.as_ref(),
        base.pubkey().as_ref(),
        &LOWER_BIN_ID.to_le_bytes(),
        &WIDTH.to_le_bytes(),
    ]);

    let initialize_position = cpi(
        accounts::InitializePositionPda {
            payer: owner.pubkey(),
            base: base.pubkey(),
            position,
            lb_pair: market.lb_pair,
            owner: owner.pubkey(),
            system_program: System::id(),
            rent: RENT_SYSVAR,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::InitializePositionPda {
            lower_bin_id: LOWER_BIN_ID,
            width: WIDTH,
        },
        Vec::new(),
    );
    market.send(initialize_position, &[&owner, &base]).unwrap();
    assert_eq!(market.read::<PositionV2>(&position).owner, owner.pubkey());

    let upper_bin_id = LOWER_BIN_ID + WIDTH - 1;
    let size = market.svm.get_account(&position).unwrap().data.len();
    let increase_length = cpi(
        accounts::IncreasePositionLength2 {
            funder: owner.pubkey(),
            lb_pair: market.lb_pair,
            position,
            owner: owner.pubkey(),
            system_program: System::id(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::IncreasePositionLength2 {
            minimum_upper_bin_id: upper_bin_id + 20,
        },
        Vec::new(),
    );
    market.send(increase_length, &[&owner]).unwrap();
    assert_eq!(
        market.read::<PositionV2>(&position).upper_bin_id,
        upper_bin_id + 20
    );
    assert!(market.svm.get_account(&position).unwrap().data.len() > size);

    let extend_downwards = cpi(
        accounts::IncreasePositionLength {
            funder: owner.pubkey(),
            lb_pair: market.lb_pair,
            position,
            owner: owner.pubkey(),
            system_program: System::id(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::IncreasePositionLength {
            length_to_add: 10,
            side: LOWER_SIDE,
        },
        Vec::new(),
    );
    market.send(extend_downwards, &[&owner]).unwrap();
    assert_eq!(
        market.read::<PositionV2>(&position).lower_bin_id,
        LOWER_BIN_ID - 10
    );

    for (side, length_to_remove) in [(LOWER_SIDE, 10), (UPPER_SIDE, 20)] {
        let decrease_length = cpi(
            accounts::DecreasePositionLength {
                rent_receiver: owner.pubkey(),
                position,
                owner: owner.pubkey(),
                system_program: System::id(),
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            },
            instruction::DecreasePositionLength {
                length_to_remove,
                side,
            },
            Vec::new(),
        );
        market.send(decrease_length, &[&owner]).unwrap();
    }
    let resized = market.read::<PositionV2>(&position);
    assert_eq!(
        (resized.lower_bin_id, resized.upper_bin_id),
        (LOWER_BIN_ID, upper_bin_id)
    );
    assert_eq!(market.svm.get_account(&position).unwrap().data.len(), size);

    let operator = Keypair::new().pubkey();
    let update_operator = cpi(
        accounts::UpdatePositionOperator {
            position,
            owner: owner.pubkey(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::UpdatePositionOperator { operator },
        Vec::new(),
    );
    market.send(update_operator, &[&owner]).unwrap();
    assert_eq!(market.read::<PositionV2>(&position).operator, operator);

    let set_bits = cpi(
        accounts::SetPermissionlessOperationBits {
            position,
            owner: owner.pubkey(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::SetPermissionlessOperationBits { bits: 1 },
        Vec::new(),
    );
    market.send(set_bits, &[&owner]).unwrap();
    assert_eq!(
        market
            .read::<PositionV2>(&position)
            .permissionless_operation_bits,
        1
    );

    let close = market.close_position(&owner.pubkey(), &position);
    market.send(close, &[&owner]).unwrap();
    assert!(!market.exists(&position));
}

#[test]
fn opens_a_position_for_another_wallet_before_activation() {
    let mut market = Market::new();
    let creator = market.funded_wallet(TOKENS);
    let activation_point = market.svm.get_sysvar::<Clock>().slot + 100;
    market.open_pool(
        &creator,
        CustomizableParams {
            activation_point: Some(activation_point),
            ..pool_params()
        },
    );
    let operator = market.funded_wallet(TOKENS);
    let owner = market.funded_wallet(TOKENS).pubkey();
    let fee_owner = Keypair::new().pubkey();
    let lock_release_point = activation_point + 1_000;
    let base = Keypair::new();
    let position = dlmm_pda(&[
        POSITION,
        market.lb_pair.as_ref(),
        base.pubkey().as_ref(),
        &LOWER_BIN_ID.to_le_bytes(),
        &WIDTH.to_le_bytes(),
    ]);

    let initialize_position = cpi(
        accounts::InitializePositionByOperator {
            payer: operator.pubkey(),
            base: base.pubkey(),
            position,
            lb_pair: market.lb_pair,
            owner,
            operator: operator.pubkey(),
            operator_token_x: market.token_x.account(&operator.pubkey()),
            owner_token_x: market.token_x.account(&owner),
            system_program: System::id(),
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        },
        instruction::InitializePositionByOperator {
            lower_bin_id: LOWER_BIN_ID,
            width: WIDTH,
            fee_owner,
            lock_release_point,
        },
        Vec::new(),
    );
    market
        .send(initialize_position, &[&operator, &base])
        .unwrap();

    let state: PositionV2 = market.read(&position);
    assert_eq!((state.owner, state.operator), (owner, operator.pubkey()));
    assert_eq!(state.fee_owner, fee_owner);
    assert_eq!(state.lock_release_point, lock_release_point);
}

#[test]
fn closes_a_position_only_if_it_is_empty() {
    let mut market = Market::new();
    let owner = market.funded_wallet(100 * TOKENS);
    let empty = market.create_position(&owner);
    let funded = market.open_position(&owner, 10 * TOKENS);

    for (position, stays) in [(empty, false), (funded, true)] {
        let close = cpi(
            accounts::ClosePositionIfEmpty {
                position,
                sender: owner.pubkey(),
                rent_receiver: owner.pubkey(),
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            },
            instruction::ClosePositionIfEmpty {},
            Vec::new(),
        );
        market.send(close, &[&owner]).unwrap();
        assert_eq!(market.exists(&position), stays);
    }
}
