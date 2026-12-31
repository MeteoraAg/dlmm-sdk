import Decimal from "decimal.js";
import { type Mint } from "@solana-program/token-2022";
import {
  type Account,
  type AccountMeta,
  type Address,
  address,
  type EncodedAccount,
  type GetAccountInfoApi,
  getI64Decoder,
  type GetMinimumBalanceForRentExemptionApi,
  type GetMultipleAccountsApi,
  type GetProgramAccountsApi,
  getStructDecoder,
  getU64Decoder,
  type Instruction,
  type Rpc,
  type TransactionSigner,
} from "@solana/kit";
import {
  type AddLiquidityParamsArgs,
  type Bin,
  type BinArray,
  type BinArrayBitmapExtension,
  type BinLiquidityDistribution,
  type BinLiquidityReduction,
  type CompressedBinDepositAmount,
  type CustomizableParams,
  type FeeInfo as GeneratedFeeInfo,
  type InitPermissionPairIx,
  type LbPair,
  type LimitOrder,
  type LimitOrderBinData,
  type LiquidityOneSideParameter,
  type LiquidityParameter,
  type LiquidityParameterByStrategy,
  type LiquidityParameterByStrategyOneSide,
  type LiquidityParameterByWeight,
  type Oracle,
  type PlaceLimitOrderParams,
  type PositionBinData as GeneratedPositionBinData,
  type PositionV2,
  type PresetParameter,
  type PresetParameter2,
  type RemainingAccountsInfo,
  type RemainingAccountsSlice,
  type RemoveLiquidityParamsArgs,
  type ResizeSide as GeneratedResizeSide,
  type RewardInfo,
  type StrategyParameters as GeneratedStrategyParameters,
  StrategyType as GeneratedStrategyType,
  type UserRewardInfo,
} from "./generated";
import { decodeRewardPerTokenStored } from "./helpers/binArray";
import { isSupportLimitOrder } from "./helpers/lbPair";
import { ParsedLimitOrder } from "./helpers/limitOrder";
import {
  RebalancePosition,
  SimulateRebalanceResp,
} from "./helpers/rebalancePosition";
import { TokenScale } from "./helpers/token2022";
import { getPriceOfBinByBinId } from "./math/price";

export type DlmmRpc = Rpc<
  GetAccountInfoApi &
    GetMultipleAccountsApi &
    GetProgramAccountsApi &
    GetMinimumBalanceForRentExemptionApi
>;

export interface ProgramAccount<T> {
  publicKey: Address;
  account: T;
}

export interface FeeInfo {
  baseFeeRatePercentage: Decimal;
  maxFeeRatePercentage: Decimal;
  protocolFeePercentage: Decimal;
}

export interface BinAndAmount {
  binId: number;
  xAmountBpsOfTotal: number;
  yAmountBpsOfTotal: number;
}

export interface TokenReserve {
  publicKey: Address;
  reserve: Address;
  mint: Account<Mint>;
  amount: bigint;
  owner: Address;
  /** Accounts that depend on the transfer are placeholders. `getTransferHookAccounts` resolves them. */
  transferHookAccountMetas: AccountMeta[];
}

/** Which way a token moves between the pool and the user. */
export type TransferDirection = "toPool" | "fromPool" | "both";

export type AccountName =
  | "binArray"
  | "binArrayBitmapExtension"
  | "claimFeeOperator"
  | "dummyZcAccount"
  | "lbPair"
  | "limitOrder"
  | "operator"
  | "oracle"
  | "positionV2"
  | "presetParameter"
  | "presetParameter2"
  | "tokenBadge";

export type { LbPair };
export type LbPairAccount = ProgramAccount<LbPair>;

export type { Bin, BinArray };
export type BinArrayAccount = ProgramAccount<BinArray>;

export type { PositionV2, LimitOrder };

export type { PresetParameter, PresetParameter2 };

export type vParameters = LbPair["vParameters"];
export type sParameters = LbPair["parameters"];
export type RewardInfos = LbPair["rewardInfos"];
export type { RewardInfo };

export type { UserRewardInfo };
export type UserFeeInfo = GeneratedFeeInfo;
export type RebalanceAddLiquidityParam = AddLiquidityParamsArgs;
export type RebalanceRemoveLiquidityParam = RemoveLiquidityParamsArgs & {
  minBinId: number | null;
  maxBinId: number | null;
};

export type { InitPermissionPairIx };
export type InitCustomizablePermissionlessPairIx = CustomizableParams;

export type { BinLiquidityDistribution, BinLiquidityReduction };

export type BinArrayBitmapExtensionAccount =
  ProgramAccount<BinArrayBitmapExtension>;
export type { BinArrayBitmapExtension };

export type {
  LiquidityParameterByWeight,
  LiquidityOneSideParameter,
  LiquidityParameterByStrategy,
  LiquidityParameterByStrategyOneSide,
  LiquidityParameter,
};

export type ProgramStrategyParameter = GeneratedStrategyParameters;
export { GeneratedStrategyType as ProgramStrategyType };

export type RemainingAccountInfo = RemainingAccountsInfo;
export type RemainingAccountsInfoSlice = RemainingAccountsSlice;

export type { CompressedBinDepositAmount };
export type CompressedBinDepositAmounts = CompressedBinDepositAmount[];

export type ResizeSideEnum = GeneratedResizeSide;
export type ExtendedPositionBinData = GeneratedPositionBinData;

export type { LimitOrderBinData, PlaceLimitOrderParams };

export interface ParsedLimitOrderWithPubkey {
  publicKey: Address;
  limitOrderData: ParsedLimitOrder;
}
export type { Oracle };

export interface LbPosition {
  publicKey: Address;
  positionData: PositionData;
  version: PositionVersion;
}

export interface PositionInfo {
  publicKey: Address;
  lbPair: LbPair;
  tokenX: TokenReserve;
  tokenY: TokenReserve;
  lbPairPositionsData: Array<LbPosition>;
}

export interface LimitOrderInfo {
  publicKey: Address;
  lbPair: LbPair;
  tokenX: TokenReserve;
  tokenY: TokenReserve;
  limitOrders: Array<ParsedLimitOrderWithPubkey>;
}

export interface FeeInfo {
  baseFeeRatePercentage: Decimal;
  maxFeeRatePercentage: Decimal;
  protocolFeePercentage: Decimal;
}

export interface EmissionRate {
  rewardOne: Decimal | undefined;
  rewardTwo: Decimal | undefined;
}

export interface SwapFee {
  feeX: bigint;
  feeY: bigint;
}

export interface LMRewards {
  rewardOne: bigint;
  rewardTwo: bigint;
}

export enum PositionVersion {
  V1,
  V2,
}

export enum PairType {
  Permissionless,
  Permissioned,
  CustomizablePermissionless,
  PermissionlessV2,
}

export enum ShrinkMode {
  ShrinkBoth,
  NoShrinkLeft,
  NoShrinkRight,
  NoShrinkBoth,
}

export const Strategy = {
  SpotBalanced: GeneratedStrategyType.SpotBalanced,
  CurveBalanced: GeneratedStrategyType.CurveBalanced,
  BidAskBalanced: GeneratedStrategyType.BidAskBalanced,
  SpotImBalanced: GeneratedStrategyType.SpotImBalanced,
  CurveImBalanced: GeneratedStrategyType.CurveImBalanced,
  BidAskImBalanced: GeneratedStrategyType.BidAskImBalanced,
};

export enum StrategyType {
  Spot,
  Curve,
  BidAsk,
}

export enum ActivationType {
  Slot,
  Timestamp,
}

// This is position struct size, it doesn't include the discriminator bytes
export const POSITION_MIN_SIZE = 8112;
export const POSITION_BIN_DATA_SIZE = 112;

export const LIMIT_ORDER_MIN_SIZE = 112;
export const LIMIT_ORDER_BIN_DATA_SIZE = 32;

export interface StrategyParameters {
  maxBinId: number;
  minBinId: number;
  strategyType: StrategyType;
  singleSidedX?: boolean;
}

export interface TQuoteCreatePositionParams {
  strategy: StrategyParameters;
}

export interface TInitializePositionAndAddLiquidityParams {
  positionPubKey: TransactionSigner;
  totalXAmount: bigint;
  totalYAmount: bigint;
  xYAmountDistribution: BinAndAmount[];
  user: TransactionSigner;
  /** The percentage the active bin may move by. 0 allows no movement. The default is 3 bins. */
  slippage?: number;
}

export interface TInitializePositionAndAddLiquidityParamsByStrategy {
  positionPubKey: TransactionSigner;
  totalXAmount: bigint;
  totalYAmount: bigint;
  strategy: StrategyParameters;
  user: TransactionSigner;
  /** The percentage the active bin may move by. 0 allows no movement. The default is 3 bins. */
  slippage?: number;
}

export type TAddLiquidityParams = Omit<
  TInitializePositionAndAddLiquidityParams,
  "positionPubKey"
> & { positionPubKey: Address };

export type TAddLiquidityParamsByStrategy = Omit<
  TInitializePositionAndAddLiquidityParamsByStrategy,
  "positionPubKey"
> & { positionPubKey: Address };

export interface InitializeMultiplePositionAndAddLiquidityByStrategyResponse {
  instructionsByPositions: {
    positionKeypair: TransactionSigner;
    initializePositionIx: Instruction;
    initializeAtaIxs: Instruction[];
    addLiquidityIxs: Instruction[][];
  }[];
}

export interface InitializeMultiplePositionAndAddLiquidityByStrategyResponse2 {
  instructionsByPositions: {
    positionKeypair: TransactionSigner;
    transactionInstructions: Instruction[][];
  }[];
  lookupTableAddress?: Address;
}

export interface TInitializeMultiplePositionAndAddLiquidityParamsByStrategy {
  totalXAmount: bigint;
  totalYAmount: bigint;
  strategy: StrategyParameters;
  user: TransactionSigner;
  /** The percentage the active bin may move by. 0 allows no movement. The default is 3 bins. */
  slippage?: number;
  customKeyPairGenerator?: () => Promise<TransactionSigner>;
}

export interface BinLiquidity {
  binId: number;
  xAmount: bigint;
  yAmount: bigint;
  supply: bigint;
  version: number;
  price: string;
  pricePerToken: string;
  pricePerTokenScaled: string;
  feeAmountXPerTokenStored: bigint;
  feeAmountYPerTokenStored: bigint;
  /**
   * These fields only applicable to limit order based pool
   */
  fulfilledOrderAmountX: bigint;
  fulfilledOrderAmountY: bigint;
  limitOrderFeeAskSide: bigint;
  limitOrderFeeBidSide: bigint;
  openOrderAmount: bigint;
  totalProcessingOrderAmount: bigint;
  processedOrderRemainingAmount: bigint;
  orderAge: number;
  limitOrderAskSide: boolean;
  /**
   * These fields only applicable to liquidity mining based pool
   */
  rewardPerTokenStored: bigint[];
}

export module BinLiquidity {
  export function fromBin(
    bin: Bin,
    binId: number,
    binStep: number,
    baseTokenDecimal: number,
    quoteTokenDecimal: number,
    version: number,
    lbPair: LbPair,
    tokenScale: TokenScale,
  ): BinLiquidity {
    const pricePerLamport = getPriceOfBinByBinId(binId, binStep).toString();
    const supportLimitOrder = isSupportLimitOrder(lbPair);

    const xAmount = bin.amountX;
    const yAmount = bin.amountY;
    const supply = bin.liquiditySupply;
    const pricePerToken = new Decimal(pricePerLamport)
      .mul(new Decimal(10 ** (baseTokenDecimal - quoteTokenDecimal)))
      .toString();
    const pricePerTokenScaled = tokenScale.scalePriceString(pricePerToken);
    const feeAmountXPerTokenStored = bin.feeAmountXPerTokenStored;
    const feeAmountYPerTokenStored = bin.feeAmountYPerTokenStored;

    if (supportLimitOrder) {
      return {
        binId,
        xAmount,
        yAmount,
        supply,
        version,
        price: pricePerLamport,
        pricePerToken,
        pricePerTokenScaled,
        feeAmountXPerTokenStored,
        feeAmountYPerTokenStored,
        rewardPerTokenStored: [0n, 0n],
        fulfilledOrderAmountX: bin.fulfilledOrderAmountX,
        fulfilledOrderAmountY: bin.fulfilledOrderAmountY,
        limitOrderFeeAskSide: bin.limitOrderFeeAskSide,
        limitOrderFeeBidSide: bin.limitOrderFeeBidSide,
        openOrderAmount: bin.openOrderAmount,
        totalProcessingOrderAmount: bin.totalProcessingOrderAmount,
        processedOrderRemainingAmount: bin.processedOrderRemainingAmount,
        orderAge: bin.orderAge,
        limitOrderAskSide: bin.limitOrderAskSide == 1,
      };
    } else {
      return {
        binId,
        xAmount,
        yAmount,
        supply,
        version,
        price: pricePerLamport,
        pricePerToken,
        pricePerTokenScaled,
        feeAmountXPerTokenStored,
        feeAmountYPerTokenStored,
        rewardPerTokenStored: decodeRewardPerTokenStored(bin),
        fulfilledOrderAmountX: 0n,
        fulfilledOrderAmountY: 0n,
        limitOrderFeeAskSide: 0n,
        limitOrderFeeBidSide: 0n,
        openOrderAmount: 0n,
        totalProcessingOrderAmount: 0n,
        processedOrderRemainingAmount: 0n,
        orderAge: 0,
        limitOrderAskSide: false,
      };
    }
  }

  export function empty(
    binId: number,
    binStep: number,
    baseTokenDecimal: number,
    quoteTokenDecimal: number,
    version: number,
    tokenScale: TokenScale,
  ): BinLiquidity {
    const pricePerLamport = getPriceOfBinByBinId(binId, binStep).toString();
    const pricePerToken = new Decimal(pricePerLamport)
      .mul(new Decimal(10 ** (baseTokenDecimal - quoteTokenDecimal)))
      .toString();

    return {
      binId,
      xAmount: 0n,
      yAmount: 0n,
      supply: 0n,
      price: pricePerLamport,
      version,
      pricePerToken,
      pricePerTokenScaled: tokenScale.scalePriceString(pricePerToken),
      feeAmountXPerTokenStored: 0n,
      feeAmountYPerTokenStored: 0n,
      rewardPerTokenStored: [0n, 0n],
      fulfilledOrderAmountX: 0n,
      fulfilledOrderAmountY: 0n,
      limitOrderFeeAskSide: 0n,
      limitOrderFeeBidSide: 0n,
      openOrderAmount: 0n,
      totalProcessingOrderAmount: 0n,
      processedOrderRemainingAmount: 0n,
      orderAge: 0,
      limitOrderAskSide: false,
    };
  }
}

export interface SwapQuote {
  consumedInAmount: bigint;
  outAmount: bigint;
  fee: bigint;
  protocolFee: bigint;
  minOutAmount: bigint;
  priceImpact: Decimal;
  binArraysPubkey: any[];
  endPrice: Decimal;
  feeOnInput: boolean;
}

export interface SwapQuoteExactOut {
  inAmount: bigint;
  outAmount: bigint;
  fee: bigint;
  priceImpact: Decimal;
  protocolFee: bigint;
  maxInAmount: bigint;
  binArraysPubkey: any[];
}

export interface IAccountsCache {
  binArrays: Map<String, BinArray>;
  lbPair: LbPair;
}

export interface PositionBinData {
  binId: number;
  price: string;
  pricePerToken: string;
  pricePerTokenScaled: string;
  binXAmount: string;
  binYAmount: string;
  binLiquidity: string;
  positionLiquidity: string;
  positionXAmount: string;
  positionXAmountScaled: string;
  positionYAmount: string;
  positionYAmountScaled: string;
  positionFeeXAmount: string;
  positionFeeXAmountScaled: string;
  positionFeeYAmount: string;
  positionFeeYAmountScaled: string;
  positionRewardAmount: string[];
}

export interface PositionData {
  totalXAmount: string;
  totalYAmount: string;
  totalXAmountScaled: string;
  totalYAmountScaled: string;
  positionBinData: PositionBinData[];
  lastUpdatedAt: bigint;
  upperBinId: number;
  lowerBinId: number;
  feeX: bigint;
  feeXScaled: bigint;
  feeY: bigint;
  feeYScaled: bigint;
  rewardOne: bigint;
  rewardTwo: bigint;
  feeOwner: Address;
  totalClaimedFeeXAmount: bigint;
  totalClaimedFeeYAmount: bigint;
  feeXExcludeTransferFee: bigint;
  feeYExcludeTransferFee: bigint;
  rewardOneExcludeTransferFee: bigint;
  rewardTwoExcludeTransferFee: bigint;
  totalXAmountExcludeTransferFee: bigint;
  totalYAmountExcludeTransferFee: bigint;
  owner: Address;
}

export interface SwapWithPriceImpactParams {
  /**
   * mint of in token
   */
  inToken: Address;
  /**
   * mint of out token
   */
  outToken: Address;
  /**
   * in token amount
   */
  inAmount: bigint;
  /**
   * price impact in bps
   */
  priceImpact: number;
  /**
   * desired lbPair to swap against
   */
  lbPair: Address;
  /**
   * user
   */
  user: TransactionSigner;
  binArraysPubkey: Address[];
}

export interface SwapParams {
  /**
   * mint of in token
   */
  inToken: Address;
  /**
   * mint of out token
   */
  outToken: Address;
  /**
   * in token amount
   */
  inAmount: bigint;
  /**
   * minimum out with slippage
   */
  minOutAmount: bigint;
  /**
   * desired lbPair to swap against
   */
  lbPair: Address;
  /**
   * user
   */
  user: TransactionSigner;
  binArraysPubkey: Address[];
}

export interface SwapExactOutParams {
  /**
   * mint of in token
   */
  inToken: Address;
  /**
   * mint of out token
   */
  outToken: Address;
  /**
   * out token amount
   */
  outAmount: bigint;
  /**
   * maximum in amount, also known as slippage
   */
  maxInAmount: bigint;
  /**
   * desired lbPair to swap against
   */
  lbPair: Address;
  /**
   * user
   */
  user: TransactionSigner;
  binArraysPubkey: Address[];
}

export interface GetOrCreateATAResponse {
  ataPubKey: Address;
  ix?: Instruction;
}

export enum BitmapType {
  U1024,
  U512,
}

export interface SeedLiquidityResponse {
  sendPositionOwnerTokenProveIxs: Instruction[];
  initializeBinArraysAndPositionIxs: Instruction[][];
  addLiquidityIxs: Instruction[][];
  costBreakdown: SeedLiquidityCostBreakdown;
}

export interface SeedLiquiditySingleBinResponse {
  instructions: Instruction[];
  costBreakdown: SeedLiquidityCostBreakdown;
}

export interface SeedLiquidityCostBreakdown {
  tokenOwnerProveAssociatedTokenAccountLamports: bigint;
  totalPositionLamports: bigint;
  totalBinArraysLamports: bigint;
  totalPositionCount: bigint;
  totalBinArraysCount: bigint;
  binArrayBitmapLamports: bigint;
}

export interface Clock {
  slot: bigint;
  epochStartTimestamp: bigint;
  epoch: bigint;
  leaderScheduleEpoch: bigint;
  unixTimestamp: bigint;
}

export const ClockLayout = getStructDecoder([
  ["slot", getU64Decoder()],
  ["epochStartTimestamp", getI64Decoder()],
  ["epoch", getU64Decoder()],
  ["leaderScheduleEpoch", getU64Decoder()],
  ["unixTimestamp", getI64Decoder()],
]);

export enum PairStatus {
  Enabled,
  Disabled,
}

export interface PairLockInfo {
  positions: Array<PositionLockInfo>;
}

export interface PositionLockInfo {
  positionAddress: Address;
  owner: Address;
  tokenXAmount: string;
  tokenYAmount: string;
  lockReleasePoint: number;
}

export enum ActionType {
  Liquidity,
  Reward,
}

export enum ResizeSide {
  Lower,
  Upper,
}

export const MEMO_PROGRAM_ID = address(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

export interface RebalancePositionResponse {
  rebalancePosition: RebalancePosition;
  simulationResult: SimulateRebalanceResp;
}

export interface RebalancePositionBinArrayRentalCostQuote {
  binArrayExistence: Set<string>;
  binArrayCount: number;
  binArrayCost: number;
  bitmapExtensionCost: number;
}

export const REBALANCE_POSITION_PADDING = new Uint8Array(31);

export interface ChunkCallbackInfo {
  chunksLoaded: number;
  totalChunks: number;
  accountsLoaded: number;
  totalAccounts: number;
}

export type ChunkCallback = (
  accounts: { pubkey: Address; account: EncodedAccount }[],
  progress: ChunkCallbackInfo,
) => void;

/**
 * Options for fetching positions with chunked RPC calls.
 */
export interface GetPositionsOpt {
  /**
   * Number of accounts to fetch per RPC call when retrieving position data.
   * Default: 100
   */
  chunkSize?: number;

  /**
   * Optional callback called as each chunk of positions is fetched.
   * Note: When isParallelExecution is false (default), callbacks fire sequentially in order.
   * When isParallelExecution is true, callbacks fire in parallel (order not guaranteed).
   */
  onChunkFetched?: ChunkCallback;

  /**
   * Controls whether chunks are fetched in parallel or sequentially.
   * Default: false (sequential execution)
   * When false, chunks are fetched sequentially and callbacks fire in order.
   * When true, callback progress is approximate due to parallel execution.
   */
  isParallelExecution?: boolean;
}

export enum PositionPermission {
  ClaimFee,
}

export enum LimitOrderStatus {
  NotFilled,
  PartialFilled,
  Fulfilled,
}
