//! The enums behind the `u8` fields of the program's accounts.
use num_enum::{IntoPrimitive, TryFromPrimitive};

#[derive(Debug, Clone, Copy, PartialEq, Eq, IntoPrimitive, TryFromPrimitive)]
#[repr(u8)]
pub enum PairStatus {
    Enabled,
    Disabled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, IntoPrimitive, TryFromPrimitive)]
#[repr(u8)]
pub enum PairType {
    Permissionless,
    Permission,
    CustomizablePermissionless,
    PermissionlessV2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, IntoPrimitive, TryFromPrimitive)]
#[repr(u8)]
pub enum ActivationType {
    Slot,
    Timestamp,
}

/// What a pair supports on top of swaps and liquidity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, IntoPrimitive, TryFromPrimitive)]
#[repr(u8)]
pub enum FunctionType {
    /// Liquidity mining once a reward is initialized, limit orders until then.
    Undetermined,
    LiquidityMining,
    LimitOrder,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, IntoPrimitive, TryFromPrimitive)]
#[repr(u8)]
pub enum CollectFeeMode {
    InputOnly,
    OnlyY,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, IntoPrimitive, TryFromPrimitive)]
#[repr(u8)]
pub enum TokenProgramFlags {
    TokenProgram,
    TokenProgram2022,
}

/// The program's view of a limit order in a bin. A `PartialFilled` order can
/// have nothing left unfilled.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitOrderStatus {
    NotFilled,
    PartialFilled,
    Fulfilled,
}
