//! PDA derivations matching the program's seeds.
use std::cmp::{max, min};

use anchor_lang::solana_program::pubkey::Pubkey;

use crate::constants::*;

fn derive(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &crate::dlmm::ID).0
}

pub fn derive_lb_pair_with_preset_parameter_key(
    preset_parameter: Pubkey,
    token_x_mint: Pubkey,
    token_y_mint: Pubkey,
) -> Pubkey {
    derive(&[
        preset_parameter.as_ref(),
        min(token_x_mint, token_y_mint).as_ref(),
        max(token_x_mint, token_y_mint).as_ref(),
    ])
}

pub fn derive_lb_pair_pda2(
    token_x_mint: Pubkey,
    token_y_mint: Pubkey,
    bin_step: u16,
    base_factor: u16,
) -> Pubkey {
    derive(&[
        min(token_x_mint, token_y_mint).as_ref(),
        max(token_x_mint, token_y_mint).as_ref(),
        &bin_step.to_le_bytes(),
        &base_factor.to_le_bytes(),
    ])
}

/// The pair PDA of the oldest permissionless pairs, one per bin step.
pub fn derive_lb_pair_pda(token_x_mint: Pubkey, token_y_mint: Pubkey, bin_step: u16) -> Pubkey {
    derive(&[
        min(token_x_mint, token_y_mint).as_ref(),
        max(token_x_mint, token_y_mint).as_ref(),
        &bin_step.to_le_bytes(),
    ])
}

pub fn derive_customizable_permissionless_lb_pair(
    token_x_mint: Pubkey,
    token_y_mint: Pubkey,
) -> Pubkey {
    derive(&[
        ILM_BASE_KEY.as_ref(),
        min(token_x_mint, token_y_mint).as_ref(),
        max(token_x_mint, token_y_mint).as_ref(),
    ])
}

pub fn derive_permission_lb_pair_pda(
    base: Pubkey,
    token_x_mint: Pubkey,
    token_y_mint: Pubkey,
    bin_step: u16,
) -> Pubkey {
    derive(&[
        base.as_ref(),
        min(token_x_mint, token_y_mint).as_ref(),
        max(token_x_mint, token_y_mint).as_ref(),
        &bin_step.to_le_bytes(),
    ])
}

pub fn derive_position_pda(lb_pair: Pubkey, base: Pubkey, lower_bin_id: i32, width: i32) -> Pubkey {
    derive(&[
        POSITION,
        lb_pair.as_ref(),
        base.as_ref(),
        &lower_bin_id.to_le_bytes(),
        &width.to_le_bytes(),
    ])
}

pub fn derive_oracle_pda(lb_pair: Pubkey) -> Pubkey {
    derive(&[ORACLE, lb_pair.as_ref()])
}

pub fn derive_bin_array_pda(lb_pair: Pubkey, bin_array_index: i64) -> Pubkey {
    derive(&[BIN_ARRAY, lb_pair.as_ref(), &bin_array_index.to_le_bytes()])
}

pub fn derive_bin_array_bitmap_extension(lb_pair: Pubkey) -> Pubkey {
    derive(&[BIN_ARRAY_BITMAP_SEED, lb_pair.as_ref()])
}

pub fn derive_reserve_pda(token_mint: Pubkey, lb_pair: Pubkey) -> Pubkey {
    derive(&[lb_pair.as_ref(), token_mint.as_ref()])
}

pub fn derive_reward_vault_pda(lb_pair: Pubkey, reward_index: u64) -> Pubkey {
    derive(&[lb_pair.as_ref(), &reward_index.to_le_bytes()])
}

pub fn derive_event_authority_pda() -> Pubkey {
    derive(&[EVENT_AUTHORITY])
}

pub fn derive_preset_parameter_pda(bin_step: u16) -> Pubkey {
    derive(&[PRESET_PARAMETER, &bin_step.to_le_bytes()])
}

pub fn derive_preset_parameter_pda2(bin_step: u16, base_factor: u16) -> Pubkey {
    derive(&[
        PRESET_PARAMETER,
        &bin_step.to_le_bytes(),
        &base_factor.to_le_bytes(),
    ])
}

pub fn derive_preset_parameter_pda_v2(index: u16) -> Pubkey {
    derive(&[PRESET_PARAMETER2, &index.to_le_bytes()])
}

pub fn derive_token_badge_pda(mint: Pubkey) -> Pubkey {
    derive(&[TOKEN_BADGE, mint.as_ref()])
}

pub fn derive_claim_protocol_fee_operator_pda(operator: Pubkey) -> Pubkey {
    derive(&[CLAIM_PROTOCOL_FEE_OPERATOR, operator.as_ref()])
}

pub fn derive_operator_pda(whitelisted_signer: Pubkey) -> Pubkey {
    derive(&[OPERATOR_PREFIX, whitelisted_signer.as_ref()])
}
