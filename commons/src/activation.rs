//! Whether a pair accepts swaps, as the program checks it.
use anchor_lang::prelude::*;

use crate::{dlmm::accounts::LbPair, ActivationType, LBError, PairStatus, PairType};

/// The slot or the timestamp, whichever the pair's activation type counts in.
pub fn get_current_point(lb_pair: &LbPair, clock: &Clock) -> Result<u64> {
    let activation_type = ActivationType::try_from(lb_pair.activation_type)
        .map_err(|_| LBError::InvalidActivationType)?;

    Ok(match activation_type {
        ActivationType::Slot => clock.slot,
        ActivationType::Timestamp => clock.unix_timestamp as u64,
    })
}

/// `swapper` matters only before activation, where the pair's pre-activation
/// swap address may already trade.
pub fn validate_swap_access(
    lb_pair: &LbPair,
    clock: &Clock,
    swapper: Option<Pubkey>,
) -> Result<()> {
    let pair_type = lb_pair.pair_type()?;
    let current_point = get_current_point(lb_pair, clock)?;
    let is_enabled = lb_pair.status()? == PairStatus::Enabled;

    let is_allowed = match pair_type {
        PairType::Permissionless | PairType::PermissionlessV2 => is_enabled,
        PairType::Permission | PairType::CustomizablePermissionless => {
            let activation_point = if swapper == Some(lb_pair.pre_activation_swap_address) {
                lb_pair
                    .activation_point
                    .saturating_sub(lb_pair.pre_activation_duration)
            } else {
                lb_pair.activation_point
            };
            is_enabled && current_point >= activation_point
        }
    };
    require!(is_allowed, LBError::PoolDisabled);

    Ok(())
}
