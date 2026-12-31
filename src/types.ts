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
  /** From here to `limitOrderAskSide`, only set on a pool with limit orders. */
  fulfilledOrderAmountX: bigint;
  fulfilledOrderAmountY: bigint;
  limitOrderFeeAskSide: bigint;
  limitOrderFeeBidSide: bigint;
  openOrderAmount: bigint;
  totalProcessingOrderAmount: bigint;
  processedOrderRemainingAmount: bigint;
  orderAge: number;
  limitOrderAskSide: boolean;
  /** Only set on a pool with liquidity mining. */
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
    const liquidity = {
      ...empty(
        binId,
        binStep,
        baseTokenDecimal,
        quoteTokenDecimal,
        version,
        tokenScale,
      ),
      xAmount: bin.amountX,
      yAmount: bin.amountY,
      supply: bin.liquiditySupply,
      feeAmountXPerTokenStored: bin.feeAmountXPerTokenStored,
      feeAmountYPerTokenStored: bin.feeAmountYPerTokenStored,
    };

    // A bin holds limit orders or rewards in the same fields, by the type of the pool
    if (!isSupportLimitOrder(lbPair)) {
      return {
        ...liquidity,
        rewardPerTokenStored: decodeRewardPerTokenStored(bin),
      };
    }
    return {
      ...liquidity,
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
  inToken: Address;
  outToken: Address;
  inAmount: bigint;
  /** The price impact the swap accepts, in BPS. */
  priceImpact: number;
  lbPair: Address;
  user: TransactionSigner;
  binArraysPubkey: Address[];
}

export interface SwapParams {
  inToken: Address;
  outToken: Address;
  inAmount: bigint;
  minOutAmount: bigint;
  lbPair: Address;
  user: TransactionSigner;
  binArraysPubkey: Address[];
}

export interface SwapExactOutParams {
  inToken: Address;
  outToken: Address;
  outAmount: bigint;
  maxInAmount: bigint;
  lbPair: Address;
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

export interface GetPositionsOpt {
  /** Accounts per request, by default 100. */
  chunkSize?: number;
  /** Runs after each chunk. */
  onChunkFetched?: ChunkCallback;
  /** Fetches the chunks in parallel, so that they can arrive in any order. By default `false`. */
  isParallelExecution?: boolean;
}

export enum PositionPermission {
  ClaimFee,
}

/** The program's status of an order in a bin. A `PartialFilled` order can have nothing left unfilled. */
export enum LimitOrderStatus {
  NotFilled,
  PartialFilled,
  Fulfilled,
}
