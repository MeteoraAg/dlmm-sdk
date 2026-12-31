import Decimal from "decimal.js";
import { address } from "@solana/kit";
import IDL from "./idl/dlmm.json";

export const DEFAULT_ADDRESS = address("11111111111111111111111111111111");

export const NATIVE_MINT = address(
  "So11111111111111111111111111111111111111112",
);

export const LAMPORTS_PER_SOL = 1_000_000_000;

export const LBCLMM_PROGRAM_IDS = {
  devnet: address("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"),
  localhost: address("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"),
  "mainnet-beta": address("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"),
};

export const ALT_ADDRESS = {
  "mainnet-beta": "JA5F83HUK9L78Y12TRLCsJZbu3Tv8pCK1GfK8mVNp1sz",
  devnet: "BD6E8oYV52P829MxDq3sEtqWKJrHh9pDSUHeaWR1jRBs",
};

export const ADMIN = {
  devnet: "3YyYuJDv6nxq94DLioHnh6dizBDy5vjhnbipUTNU4z6r",
  localhost: "bossj3JvwiNK7pvjr149DqdtJxf2gdygbcmEPTkb2F1",
};

export enum Network {
  MAINNET = "mainnet-beta",
  TESTNET = "testnet",
  DEVNET = "devnet",
  LOCAL = "localhost",
}

export const BASIS_POINT_MAX = 10000;
export const SCALE_OFFSET = 64;
export const SCALE = 1n << BigInt(SCALE_OFFSET);

export const FEE_PRECISION = 1_000_000_000n;
export const MAX_FEE_RATE = 100_000_000n;

// Layout version of the bin arrays the program creates
export const BIN_ARRAY_DEFAULT_VERSION = 2;

/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const BIN_ARRAY_FEE = 0.0264298;
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const POSITION_FEE = 0.0212386;
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const TOKEN_ACCOUNT_FEE = 0.000754475;
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const POOL_FEE = 0.0026574;
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const BIN_ARRAY_BITMAP_FEE = 0.0043878;

/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const BIN_ARRAY_FEE_BN = BigInt(
  new Decimal(BIN_ARRAY_FEE).mul(LAMPORTS_PER_SOL).toFixed(),
);
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const POSITION_FEE_BN = BigInt(
  new Decimal(POSITION_FEE).mul(LAMPORTS_PER_SOL).toFixed(),
);
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const TOKEN_ACCOUNT_FEE_BN = BigInt(
  new Decimal(TOKEN_ACCOUNT_FEE).mul(LAMPORTS_PER_SOL).toFixed(),
);
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const POOL_FEE_BN = BigInt(
  new Decimal(POOL_FEE).mul(LAMPORTS_PER_SOL).toFixed(),
);
/** @deprecated The cluster sets the rent. Read it with `getMinimumBalanceForRentExemption`. */
export const BIN_ARRAY_BITMAP_FEE_BN = BigInt(
  new Decimal(BIN_ARRAY_BITMAP_FEE).mul(LAMPORTS_PER_SOL).toFixed(),
);

function getIdlConstant(name: string) {
  return IDL.constants.find((constant) => constant.name == name)?.value ?? 0;
}

export const MAX_BIN_ARRAY_SIZE = BigInt(getIdlConstant("MAX_BIN_PER_ARRAY"));
export const DEFAULT_BIN_PER_POSITION = BigInt(
  getIdlConstant("DEFAULT_BIN_PER_POSITION"),
);
export const BIN_ARRAY_BITMAP_SIZE = BigInt(
  getIdlConstant("BIN_ARRAY_BITMAP_SIZE"),
);
export const EXTENSION_BINARRAY_BITMAP_SIZE = BigInt(
  getIdlConstant("EXTENSION_BINARRAY_BITMAP_SIZE"),
);
export const POSITION_MAX_LENGTH = BigInt(
  getIdlConstant("POSITION_MAX_LENGTH"),
);
export const MAX_RESIZE_LENGTH = BigInt(getIdlConstant("MAX_RESIZE_LENGTH"));
export const MAX_BIN_ID_PER_BIN_STEP = Number(
  getIdlConstant("MAX_BIN_ID_PER_BIN_STEP"),
);

export const SIMULATION_USER = address(
  "HrY9qR5TiB2xPzzvbBu5KrBorMfYGQXh9osXydz4jy9s",
);

export const PRECISION = new Decimal("18446744073709551616"); // 2^64

export const MAX_CLAIM_ALL_ALLOWED = 2;

export const MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX = 26;

export const MAX_ACTIVE_BIN_SLIPPAGE = 3;

export const ILM_BASE = address("MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1");

export const MAX_EXTRA_BIN_ARRAYS = 3;
export const U64_MAX = 18446744073709551615n;

export const MAX_BINS_PER_POSITION = POSITION_MAX_LENGTH;
export const MAX_BIN_PER_LIMIT_ORDER = BigInt(
  getIdlConstant("MAX_BIN_PER_LIMIT_ORDER"),
);
export const LIMIT_ORDER_FEE_SHARE = Number(
  getIdlConstant("LIMIT_ORDER_FEE_SHARE"),
);
export const MINIMUM_LIQUIDITY = BigInt(getIdlConstant("MINIMUM_LIQUIDITY"));

export enum FunctionType {
  // Undetermined pair type means the function type cannot be represented by PairFunctionType enum itself. The system will decide whether it's LO or LM based on whether rewards was initialized.
  Undetermined = 0,
  LiquidityMining = 1,
  LimitOrder = 2,
}

export enum ConcreteFunctionType {
  LimitOrder = 0,
  LiquidityMining = 1,
}

export enum CollectFeeMode {
  InputOnly = 0,
  OnlyY = 1,
}
