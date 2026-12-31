pub use crate::dlmm::constants::*;

use anchor_lang::solana_program::pubkey::Pubkey;

/// Base key of the customizable permissionless pair PDA.
pub const ILM_BASE_KEY: Pubkey =
    Pubkey::from_str_const("MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1");

/// Seeds that the IDL does not list.
pub mod seeds {
    pub const TOKEN_BADGE: &[u8] = b"token_badge";
    pub const EVENT_AUTHORITY: &[u8] = b"__event_authority";
}
pub use seeds::*;
