import Decimal from "decimal.js";
import {
  AccountMeta,
  Address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import {
  BASIS_POINT_MAX,
  CollectFeeMode,
  ConcreteFunctionType,
  DEFAULT_ADDRESS,
  FEE_PRECISION,
  MAX_FEE_RATE,
  PRECISION,
} from "./constants";
import { IDynamicOracle } from "./helpers/oracle";
import {
  RebalanceWithDeposit,
  RebalanceWithWithdraw,
} from "./helpers/rebalancePosition";
import { getProgramAddress, Opt } from "./helpers/utils";
import { getTotalFee } from "./math/fee";
import { getBinIdFromPrice, getPricePerLamport } from "./math/price";
import {
  ClaimAllLMRewardsParams,
  ClaimAllRewardsByPositionParams,
  ClaimAllRewardsParams,
  ClaimAllSwapFeeParams,
  ClaimLMRewardParams,
  ClaimSwapFeeParams,
} from "./services/claim";
import {
  CancelLimitOrderParams,
  CloseLimitOrderIfEmptyParams,
  PlaceLimitOrderParams,
  QuoteCreateLimitOrderParams,
} from "./services/limitOrder";
import { RemoveLiquidityParams } from "./services/liquidity";
import {
  ClosePositionIfEmptyParams,
  ClosePositionParams,
  CreateEmptyPositionParams,
  EnablePositionPermissionlessClaimFeeParams,
  InitializePositionByOperatorParams,
} from "./services/position";
import { fetchPoolStates, refetchPoolState } from "./services/state";
import {
  ActionType,
  ActivationType,
  BinArray,
  BinArrayAccount,
  BinArrayBitmapExtensionAccount,
  BinLiquidity,
  Clock,
  DlmmRpc,
  EmissionRate,
  FeeInfo,
  GetPositionsOpt,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse2,
  LbPair,
  LbPairAccount,
  LbPosition,
  LimitOrderInfo,
  PairLockInfo,
  PairStatus,
  PairType,
  ParsedLimitOrderWithPubkey,
  PositionData,
  PositionInfo,
  RebalancePositionBinArrayRentalCostQuote,
  RebalancePositionResponse,
  RemainingAccountsInfoSlice,
  ResizeSide,
  SeedLiquidityResponse,
  SeedLiquiditySingleBinResponse,
  sParameters,
  StrategyParameters,
  StrategyType,
  SwapExactOutParams,
  SwapParams,
  SwapQuote,
  SwapQuoteExactOut,
  SwapWithPriceImpactParams,
  TAddLiquidityParams,
  TAddLiquidityParamsByStrategy,
  TInitializePositionAndAddLiquidityParams,
  TInitializePositionAndAddLiquidityParamsByStrategy,
  TokenReserve,
  TQuoteCreatePositionParams,
  TransferDirection,
  vParameters,
} from "./types";
import * as binsService from "./services/bins";
import * as claimService from "./services/claim";
import * as limitOrderService from "./services/limitOrder";
import * as liquidityService from "./services/liquidity";
import * as oracleService from "./services/oracle";
import * as poolService from "./services/pool";
import * as positionService from "./services/position";
import * as quoteService from "./services/quote";
import * as rebalanceService from "./services/rebalance";
import * as seedLiquidityService from "./services/seedLiquidity";
import * as swapService from "./services/swap";
import * as transferHookService from "./services/transferHook";

export class DLMM {
  constructor(
    public pubkey: Address,
    public rpc: DlmmRpc,
    public programAddress: Address,
    public lbPair: LbPair,
    public binArrayBitmapExtension: BinArrayBitmapExtensionAccount | null,
    public tokenX: TokenReserve,
    public tokenY: TokenReserve,
    public rewards: Array<TokenReserve | null>,
    public clock: Clock,
    public opt?: Opt,
  ) {}

  /** Fetches every pool of the program. */
  static getLbPairs(rpc: DlmmRpc, opt?: Opt): Promise<LbPairAccount[]> {
    return poolService.getLbPairs(rpc, opt);
  }

  /**
   * Finds the pool of a token pair with the given bin step and base fee. The RPC has to support `getProgramAccounts`.
   * @param concreteFunctionType Omit it to match any type. A pool created from an indexed preset parameter then has to
   * be a limit order pool.
   * @param collectFeeMode Omit it to match any mode. A pool created from an indexed preset parameter then has to
   * collect fees on the input only.
   * @returns The address of the pool, or null when there is none.
   */
  static getPairPubkeyIfExists(
    rpc: DlmmRpc,
    tokenX: Address,
    tokenY: Address,
    binStep: number,
    baseFactor: number,
    baseFeePowerFactor: number,
    concreteFunctionType?: ConcreteFunctionType,
    collectFeeMode?: CollectFeeMode,
    opt?: Opt,
  ): Promise<Address | null> {
    return poolService.getPairPubkeyIfExists(
      rpc,
      tokenX,
      tokenY,
      binStep,
      baseFactor,
      baseFeePowerFactor,
      concreteFunctionType,
      collectFeeMode,
      opt,
    );
  }

  /**
   * Finds the customizable permissionless pool of a token pair.
   * @returns The address of the pool, or null when there is none.
   */
  static getCustomizablePermissionlessLbPairIfExists(
    rpc: DlmmRpc,
    tokenX: Address,
    tokenY: Address,
    opt?: Opt,
  ): Promise<Address | null> {
    return poolService.getCustomizablePermissionlessLbPairIfExists(
      rpc,
      tokenX,
      tokenY,
      opt,
    );
  }

  /** Loads a pool. */
  static async create(rpc: DlmmRpc, dlmm: Address, opt?: Opt): Promise<DLMM> {
    const [pool] = await DLMM.createMultiple(rpc, [dlmm], opt);
    return pool;
  }

  /** Loads several pools with shared account reads. The result is in the order of `dlmmList`. */
  static async createMultiple(
    rpc: DlmmRpc,
    dlmmList: Array<Address>,
    opt?: Opt,
  ): Promise<DLMM[]> {
    const programAddress = getProgramAddress(opt);
    const states = await fetchPoolStates(rpc, programAddress, dlmmList);

    return states.map(
      (state, i) =>
        new DLMM(
          dlmmList[i],
          rpc,
          programAddress,
          state.lbPair,
          state.binArrayBitmapExtension,
          state.tokenX,
          state.tokenY,
          state.rewards,
          state.clock,
          opt,
        ),
    );
  }

  /** Fetches every `PresetParameter` and `PresetParameter2` account. */
  static getAllPresetParameters(rpc: DlmmRpc, opt?: Opt) {
    return poolService.getAllPresetParameters(rpc, opt);
  }

  /**
   * Fetches the positions of a user in every pool.
   * @returns The positions, keyed by pool address.
   */
  static getAllLbPairPositionsByUser(
    rpc: DlmmRpc,
    userPubKey: Address,
    opt?: Opt,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<Map<string, PositionInfo>> {
    return positionService.getAllLbPairPositionsByUser(
      rpc,
      userPubKey,
      opt,
      getPositionsOpt,
    );
  }

  /**
   * Fetches the positions of a user in the pools that have `tokenMint` as token X or token Y.
   * @returns The positions, keyed by pool address.
   */
  static getPositionsByUserAndTokenAddress(
    rpc: DlmmRpc,
    userPubKey: Address,
    tokenMint: Address,
    opt?: Opt,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<Map<string, PositionInfo>> {
    return positionService.getPositionsByUserAndTokenAddress(
      rpc,
      userPubKey,
      tokenMint,
      opt,
      getPositionsOpt,
    );
  }

  /**
   * Fetches the limit orders of a user in the pools that have `tokenMint` as token X or token Y.
   * @returns The limit orders, keyed by pool address.
   */
  static getLimitOrdersByUserAndTokenAddress(
    rpc: DlmmRpc,
    userPubKey: Address,
    tokenMint: Address,
    opt?: Opt,
  ): Promise<Map<string, LimitOrderInfo>> {
    return limitOrderService.getLimitOrdersByUserAndTokenAddress(
      rpc,
      userPubKey,
      tokenMint,
      opt,
    );
  }

  /** Converts a price per token to a price per lamport. */
  public static getPricePerLamport(
    tokenXDecimal: number,
    tokenYDecimal: number,
    price: number,
  ): string {
    return getPricePerLamport(tokenXDecimal, tokenYDecimal, price);
  }

  /**
   * Converts a price per lamport to a bin ID.
   * @param min Rounds down when true, up when false.
   */
  public static getBinIdFromPrice(
    price: string | number | Decimal,
    binStep: number,
    min: boolean,
  ): number {
    return getBinIdFromPrice(price, binStep, min);
  }

  /**
   * Fetches the positions of this pool whose liquidity is still locked.
   * @param lockDurationOpt Only returns positions locked for longer than this, in seconds or slots depending on the
   * activation type of the pool.
   */
  getLbPairLockInfo(
    lockDurationOpt?: number,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<PairLockInfo> {
    return poolService.getLbPairLockInfo(
      this,
      lockDurationOpt,
      getPositionsOpt,
    );
  }

  /**
   * Creates a customizable permissionless pool for SPL Token or Token 2022 mints.
   * @param activeId The bin ID of the starting price.
   * @param feeBps The base fee, in basis points.
   * @param activationPoint The timestamp or slot the pool opens at, depending on `activationType`.
   * @param creatorPoolOnOffControl Lets the creator enable and disable the pool.
   * @param concreteFunctionType Defaults to limit order. The program rejects liquidity mining for new pools.
   * @param collectFeeMode Defaults to input only.
   */
  static createCustomizablePermissionlessLbPair2(
    rpc: DlmmRpc,
    binStep: number,
    tokenX: Address,
    tokenY: Address,
    activeId: number,
    feeBps: number,
    activationType: ActivationType,
    hasAlphaVault: boolean,
    creatorKey: TransactionSigner,
    activationPoint?: bigint,
    creatorPoolOnOffControl?: boolean,
    concreteFunctionType?: ConcreteFunctionType,
    collectFeeMode?: CollectFeeMode,
    opt?: Opt,
  ): Promise<{ instructions: Instruction[] }> {
    return poolService.createCustomizablePermissionlessLbPair2(
      rpc,
      binStep,
      tokenX,
      tokenY,
      activeId,
      feeBps,
      activationType,
      hasAlphaVault,
      creatorKey,
      activationPoint,
      creatorPoolOnOffControl,
      concreteFunctionType,
      collectFeeMode,
      opt,
    );
  }

  /**
   * Creates a customizable permissionless pool for SPL Token mints.
   * @param activeId The bin ID of the starting price.
   * @param feeBps The base fee, in basis points.
   * @param activationPoint The timestamp or slot the pool opens at, depending on `activationType`.
   * @param creatorPoolOnOffControl Lets the creator enable and disable the pool.
   * @param concreteFunctionType Defaults to limit order. The program rejects liquidity mining for new pools.
   * @param collectFeeMode Defaults to input only.
   */
  static createCustomizablePermissionlessLbPair(
    rpc: DlmmRpc,
    binStep: number,
    tokenX: Address,
    tokenY: Address,
    activeId: number,
    feeBps: number,
    activationType: ActivationType,
    hasAlphaVault: boolean,
    creatorKey: TransactionSigner,
    activationPoint?: bigint,
    creatorPoolOnOffControl?: boolean,
    concreteFunctionType?: ConcreteFunctionType,
    collectFeeMode?: CollectFeeMode,
    opt?: Opt,
  ): Promise<{ instructions: Instruction[] }> {
    return poolService.createCustomizablePermissionlessLbPair(
      rpc,
      binStep,
      tokenX,
      tokenY,
      activeId,
      feeBps,
      activationType,
      hasAlphaVault,
      creatorKey,
      activationPoint,
      creatorPoolOnOffControl,
      concreteFunctionType,
      collectFeeMode,
      opt,
    );
  }

  /**
   * Creates a pool from a preset parameter for SPL Token mints.
   * @param activeId The bin ID of the starting price.
   * @throws If the pool already exists at the address the program gives it.
   */
  static createLbPair(
    rpc: DlmmRpc,
    funder: TransactionSigner,
    tokenX: Address,
    tokenY: Address,
    binStep: number,
    baseFactor: number,
    presetParameter: Address,
    activeId: number,
    opt?: Opt,
  ): Promise<{ instructions: Instruction[] }> {
    return poolService.createLbPair(
      rpc,
      funder,
      tokenX,
      tokenY,
      binStep,
      baseFactor,
      presetParameter,
      activeId,
      opt,
    );
  }

  /**
   * Creates a pool from a preset parameter for SPL Token or Token 2022 mints.
   * @param activeId The bin ID of the starting price.
   * @throws If the pool already exists at the address the program gives it.
   */
  static createLbPair2(
    rpc: DlmmRpc,
    funder: TransactionSigner,
    tokenX: Address,
    tokenY: Address,
    presetParameter: Address,
    activeId: number,
    opt?: Opt,
  ): Promise<{ instructions: Instruction[] }> {
    return poolService.createLbPair2(
      rpc,
      funder,
      tokenX,
      tokenY,
      presetParameter,
      activeId,
      opt,
    );
  }

  /** Reloads the pool, its bitmap extension, tokens, rewards and the clock. */
  public async refetchStates(): Promise<void> {
    Object.assign(this, await refetchPoolState(this));
  }

  /**
   * Enables or disables a customizable permissionless pool. Only its creator can.
   * The pool must have been created with `creatorPoolOnOffControl` and without an alpha vault. After the activation
   * point it can only be enabled.
   */
  setPairStatusPermissionless(enable: boolean, creator: TransactionSigner) {
    return poolService.setPairStatusPermissionless(this, enable, creator);
  }

  /** Fetches every bin array of the pool. */
  getBinArrays(): Promise<BinArrayAccount[]> {
    return binsService.getBinArrays(this);
  }

  /**
   * Fetches the bin arrays with liquidity that a swap crosses first, starting at the active bin.
   * @param swapForY True when token X is swapped for token Y.
   * @param count The most bin arrays to return. Defaults to 4.
   */
  getBinArrayForSwap(
    swapForY: boolean,
    count?: number,
  ): Promise<BinArrayAccount[]> {
    return binsService.getBinArrayForSwap(this, swapForY, count);
  }

  /** Calculates the base fee and the maximum fee of a pool, in percent. */
  public static calculateFeeInfo(
    baseFactor: number | string,
    binStep: number | string,
    baseFeePowerFactor?: number | string,
  ): Omit<FeeInfo, "protocolFeePercentage"> {
    const baseFeeRate =
      BigInt(baseFactor) *
      BigInt(binStep) *
      10n *
      10n ** BigInt(baseFeePowerFactor ?? 0);
    const baseFeeRatePercentage = new Decimal(baseFeeRate.toString())
      .mul(new Decimal(100))
      .div(new Decimal(FEE_PRECISION.toString()));
    const maxFeeRatePercentage = new Decimal(MAX_FEE_RATE.toString())
      .mul(new Decimal(100))
      .div(new Decimal(FEE_PRECISION.toString()));

    return {
      baseFeeRatePercentage,
      maxFeeRatePercentage,
    };
  }

  /** Returns the base fee, the maximum fee and the protocol's share of the fee, in percent. */
  public getFeeInfo(): FeeInfo {
    const { baseFactor, protocolShare } = this.lbPair.parameters;

    const { baseFeeRatePercentage, maxFeeRatePercentage } =
      DLMM.calculateFeeInfo(
        baseFactor,
        this.lbPair.binStep,
        this.lbPair.parameters.baseFeePowerFactor,
      );

    const protocolFeePercentage = new Decimal(protocolShare.toString())
      .mul(new Decimal(100))
      .div(new Decimal(BASIS_POINT_MAX));

    return {
      baseFeeRatePercentage,
      maxFeeRatePercentage,
      protocolFeePercentage,
    };
  }

  /** Returns the current total fee, in percent: the base fee plus the variable fee. */
  public getDynamicFee(): Decimal {
    let vParameterClone = Object.assign({}, this.lbPair.vParameters);
    let activeId = this.lbPair.activeId;
    const sParameters = this.lbPair.parameters;

    const currentTimestamp = Number(this.clock.unixTimestamp);
    DLMM.updateReference(
      activeId,
      vParameterClone,
      sParameters,
      currentTimestamp,
    );
    DLMM.updateVolatilityAccumulator(vParameterClone, sParameters, activeId);

    const totalFee = getTotalFee(
      this.lbPair.binStep,
      sParameters,
      vParameterClone,
    );
    return new Decimal(totalFee.toString())
      .div(new Decimal(FEE_PRECISION.toString()))
      .mul(100);
  }

  /** Returns the emission rate of each reward per second, in lamports, or undefined once the reward has ended. */
  public getEmissionRate(): EmissionRate {
    const now = Number(this.clock.unixTimestamp);
    const [rewardOneEmissionRate, rewardTwoEmissionRate] =
      this.lbPair.rewardInfos.map(({ rewardRate, rewardDurationEnd }) =>
        now >= Number(rewardDurationEnd) ? undefined : rewardRate,
      );

    return {
      rewardOne:
        rewardOneEmissionRate !== undefined
          ? new Decimal(rewardOneEmissionRate.toString()).div(PRECISION)
          : undefined,
      rewardTwo:
        rewardTwoEmissionRate !== undefined
          ? new Decimal(rewardTwoEmissionRate.toString()).div(PRECISION)
          : undefined,
    };
  }
  /** Fetches the active bin and the given number of bins on each side of it. */
  getBinsAroundActiveBin(
    numberOfBinsToTheLeft: number,
    numberOfBinsToTheRight: number,
  ): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
    return binsService.getBinsAroundActiveBin(
      this,
      numberOfBinsToTheLeft,
      numberOfBinsToTheRight,
    );
  }

  /**
   * Fetches the bins between two prices.
   * For a Token 2022 mint with a scaled UI amount, pass the unscaled price, not `pricePerTokenScaled`.
   */
  getBinsBetweenMinAndMaxPrice(
    minPrice: number,
    maxPrice: number,
  ): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
    return binsService.getBinsBetweenMinAndMaxPrice(this, minPrice, maxPrice);
  }

  /**
   * Fetches the bins between two bin IDs.
   * @param lowerBinArray The bin array of `lowerBinId`, to save fetching it.
   * @param upperBinArray The bin array of `upperBinId`, to save fetching it.
   */
  getBinsBetweenLowerAndUpperBound(
    lowerBinId: number,
    upperBinId: number,
    lowerBinArray?: BinArray,
    upperBinArray?: BinArray,
  ): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
    return binsService.getBinsBetweenLowerAndUpperBound(
      this,
      lowerBinId,
      upperBinId,
      lowerBinArray,
      upperBinArray,
    );
  }

  /** Converts a price per token to a price per lamport. */
  public toPricePerLamport(price: number): string {
    return DLMM.getPricePerLamport(
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
      price,
    );
  }

  /** Converts a price per lamport to a price per token. */
  public fromPricePerLamport(pricePerLamport: number): string {
    return new Decimal(pricePerLamport)
      .div(
        new Decimal(
          10 **
            (this.tokenY.mint.data.decimals - this.tokenX.mint.data.decimals),
        ),
      )
      .toString();
  }

  /** Converts a scaled price per token, such as `pricePerTokenScaled`, to a price per lamport. */
  public toPricePerLamportScale(price: number): string {
    const rawPrice = binsService
      .getTokenScale(this)
      .unscalePrice(new Decimal(price));

    return this.toPricePerLamport(rawPrice.toNumber());
  }

  /** Converts a price per lamport to a scaled price per token. */
  public fromPricePerLamportScale(pricePerLamport: number): string {
    return binsService
      .getTokenScale(this)
      .scalePrice(new Decimal(this.fromPricePerLamport(pricePerLamport)))
      .toString();
  }

  /** Fetches the active bin. */
  getActiveBin(): Promise<BinLiquidity> {
    return binsService.getActiveBin(this);
  }

  /**
   * Converts a price per lamport to a bin ID of this pool.
   * For a scaled price, convert it with {@link toPricePerLamportScale} first.
   * @param min Rounds down when true, up when false.
   */
  public getBinIdFromPrice(price: number, min: boolean): number {
    return DLMM.getBinIdFromPrice(price, this.lbPair.binStep, min);
  }

  /** Fetches the limit orders of a user in this pool. */
  getLimitOrderByUserAndLbPair(
    userPubKey: Address,
  ): Promise<ParsedLimitOrderWithPubkey[]> {
    return limitOrderService.getLimitOrderByUserAndLbPair(this, userPubKey);
  }

  /** Fetches a limit order of this pool. */
  getLimitOrder(limitOrder: Address): Promise<ParsedLimitOrderWithPubkey> {
    return limitOrderService.getLimitOrder(this, limitOrder);
  }

  /**
   * Fetches the active bin and the positions of a user in this pool.
   * @param userPubKey Omit it to get the active bin only.
   */
  getPositionsByUserAndLbPair(
    userPubKey?: Address,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<{
    activeBin: BinLiquidity;
    userPositions: Array<LbPosition>;
  }> {
    return positionService.getPositionsByUserAndLbPair(
      this,
      userPubKey,
      getPositionsOpt,
    );
  }

  /**
   * Quotes the rent for adding bins to the upper side of a position, and for the bin arrays they need.
   * @param binCountToExpand The number of bins to add.
   */
  quoteExtendPosition(
    currentMinBinId: number,
    currentMaxBinId: number,
    binCountToExpand: number,
  ) {
    return positionService.quoteExtendPosition(
      this,
      currentMinBinId,
      currentMaxBinId,
      binCountToExpand,
    );
  }

  /** Quotes the rent for creating a position, and for the bin arrays it needs. */
  quoteCreatePosition(params: TQuoteCreatePositionParams) {
    return positionService.quoteCreatePosition(this, params);
  }

  /**
   * Quotes the rent for placing a limit order.
   * @param params.relativeBin When set, the bin IDs are offsets from the active bin.
   */
  quoteCreateLimitOrder(params: QuoteCreateLimitOrderParams) {
    return limitOrderService.quoteCreateLimitOrder(this, params);
  }

  /** Creates a position without liquidity, and the bin arrays it needs. */
  createEmptyPosition(params: CreateEmptyPositionParams) {
    return positionService.createEmptyPosition(this, params);
  }

  /** Fetches a position of this pool. */
  getPosition(positionPubKey: Address): Promise<LbPosition> {
    return positionService.getPosition(this, positionPubKey);
  }

  /**
   * Creates as many positions as the bin range needs and deposits into them by strategy. The deposits can be sent in
   * parallel.
   * @param positionKeypairGenerator Returns the given number of position signers.
   * @param slippagePercentage How far the active bin may move, in percent.
   * @param altAddress The lookup table to build for. Defaults to the one of the cluster.
   */
  initializeMultiplePositionAndAddLiquidityByStrategy2(
    positionKeypairGenerator: (count: number) => Promise<TransactionSigner[]>,
    totalXAmount: bigint,
    totalYAmount: bigint,
    strategy: StrategyParameters,
    owner: TransactionSigner,
    payer: TransactionSigner,
    slippagePercentage: number,
    altAddress?: Address,
  ): Promise<InitializeMultiplePositionAndAddLiquidityByStrategyResponse2> {
    return liquidityService.initializeMultiplePositionAndAddLiquidityByStrategy2(
      this,
      positionKeypairGenerator,
      totalXAmount,
      totalYAmount,
      strategy,
      owner,
      payer,
      slippagePercentage,
      altAddress,
    );
  }

  /**
   * Creates as many positions as the bin range needs and deposits into them by strategy. Each position has its own
   * instructions.
   * @param positionKeypairGenerator Returns the given number of position signers.
   * @param slippagePercentage How far the active bin may move, in percent.
   */
  initializeMultiplePositionAndAddLiquidityByStrategy(
    positionKeypairGenerator: (count: number) => Promise<TransactionSigner[]>,
    totalXAmount: bigint,
    totalYAmount: bigint,
    strategy: StrategyParameters,
    owner: TransactionSigner,
    payer: TransactionSigner,
    slippagePercentage: number,
  ): Promise<InitializeMultiplePositionAndAddLiquidityByStrategyResponse> {
    return liquidityService.initializeMultiplePositionAndAddLiquidityByStrategy(
      this,
      positionKeypairGenerator,
      totalXAmount,
      totalYAmount,
      strategy,
      owner,
      payer,
      slippagePercentage,
    );
  }

  /**
   * Deposits into a position by strategy, over as many transactions as it takes. The position grows when the range
   * reaches past it, and the transactions then have to land in the returned order.
   * @param params.slippage How far the active bin may move, in percent. The existing bin arrays it can reach are
   * passed as well, which adds accounts to the transaction.
   */
  addLiquidityByStrategyChunkable(
    params: TAddLiquidityParamsByStrategy,
  ): Promise<{ instructions: Instruction[] }[]> {
    return liquidityService.addLiquidityByStrategyChunkable(this, params);
  }

  /**
   * Creates a position and deposits into it by strategy.
   * @param params.slippage How far the active bin may move, in percent.
   */
  initializePositionAndAddLiquidityByStrategy(
    params: TInitializePositionAndAddLiquidityParamsByStrategy,
  ) {
    return liquidityService.initializePositionAndAddLiquidityByStrategy(
      this,
      params,
    );
  }

  /**
   * Creates a position and deposits into it by weight. Supports SPL Token mints only.
   * @deprecated Use `initializePositionAndAddLiquidityByStrategy`.
   * @param params.xYAmountDistribution The share of each token per bin, in basis points.
   * @param params.slippage How far the active bin may move, in percent.
   */
  initializePositionAndAddLiquidityByWeight(
    params: TInitializePositionAndAddLiquidityParams,
  ): Promise<
    { instructions: Instruction[] } | { instructions: Instruction[] }[]
  > {
    return liquidityService.initializePositionAndAddLiquidityByWeight(
      this,
      params,
    );
  }

  /**
   * Deposits into a position by strategy.
   * @param params.slippage How far the active bin may move, in percent.
   */
  addLiquidityByStrategy(params: TAddLiquidityParamsByStrategy): Promise<{
    instructions: Instruction[];
  }> {
    return liquidityService.addLiquidityByStrategy(this, params);
  }

  /**
   * Deposits into a position by weight, over as many transactions as it takes.
   * @param params.xYAmountDistribution The share of each token per bin, in basis points.
   * @param params.slippage How far the active bin may move, in percent.
   * @param binPerChunk The number of bins per transaction.
   */
  addLiquidityByWeight2(
    params: TAddLiquidityParams,
    binPerChunk?: number,
  ): Promise<{ instructions: Instruction[] }[]> {
    return liquidityService.addLiquidityByWeight2(this, params, binPerChunk);
  }

  /**
   * Deposits into a position by weight. Supports SPL Token mints only.
   * @deprecated Use `addLiquidityByStrategy`.
   * @param params.xYAmountDistribution The share of each token per bin, in basis points.
   * @param params.slippage How far the active bin may move, in percent.
   */
  addLiquidityByWeight(
    params: TAddLiquidityParams,
  ): Promise<
    { instructions: Instruction[] } | { instructions: Instruction[] }[]
  > {
    return liquidityService.addLiquidityByWeight(this, params);
  }

  /**
   * Withdraws a share of the liquidity in a bin range of a position.
   * @param params.bps The share to withdraw, in basis points.
   * @param params.shouldClaimAndClose Also claims the fees and rewards and closes the position.
   * @param params.skipUnwrapSOL Leaves the withdrawn SOL wrapped, for example to zap out of it.
   */
  removeLiquidity(
    params: RemoveLiquidityParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return liquidityService.removeLiquidity(this, params);
  }

  /** Closes a position when it is empty, and does nothing otherwise. */
  closePositionIfEmpty(
    params: ClosePositionIfEmptyParams,
  ): Promise<{ instructions: Instruction[] }> {
    return positionService.closePositionIfEmpty(this, params);
  }

  /** Closes an empty position. */
  closePosition(
    params: ClosePositionParams,
  ): Promise<{ instructions: Instruction[] }> {
    return positionService.closePosition(this, params);
  }

  /**
   * Quotes a swap for an exact output amount.
   * @param swapForY True when token X is swapped for token Y.
   * @param allowedSlippage In basis points.
   * @param binArrays The bin arrays from `getBinArrayForSwap`.
   * @param maxExtraBinArrays How many bin arrays to add beyond the ones the swap needs, in case the price moves.
   * @throws {DlmmSdkError}
   */
  swapQuoteExactOut(
    outAmount: bigint,
    swapForY: boolean,
    allowedSlippage: number,
    binArrays: BinArrayAccount[],
    maxExtraBinArrays?: number,
  ): SwapQuoteExactOut {
    return quoteService.swapQuoteExactOut(
      this,
      outAmount,
      swapForY,
      allowedSlippage,
      binArrays,
      maxExtraBinArrays,
    );
  }

  /**
   * Quotes a swap of an exact input amount.
   * @param swapForY True when token X is swapped for token Y.
   * @param allowedSlippage In basis points.
   * @param binArrays The bin arrays from `getBinArrayForSwap`.
   * @param isPartialFill Quotes what can be filled when the liquidity runs out, instead of throwing.
   * @param maxExtraBinArrays How many bin arrays to add beyond the ones the swap needs, in case the price moves.
   * @throws {DlmmSdkError}
   */
  swapQuote(
    inAmount: bigint,
    swapForY: boolean,
    allowedSlippage: number,
    binArrays: BinArrayAccount[],
    isPartialFill?: boolean,
    maxExtraBinArrays?: number,
  ): SwapQuote {
    return quoteService.swapQuote(
      this,
      inAmount,
      swapForY,
      allowedSlippage,
      binArrays,
      isPartialFill,
      maxExtraBinArrays,
    );
  }

  /** Swaps for an exact output amount. */
  swapExactOut(
    params: SwapExactOutParams,
  ): Promise<{ instructions: Instruction[] }> {
    return swapService.swapExactOut(this, params);
  }

  /**
   * Swaps an exact input amount and fails when the price moves too far.
   * @param params.priceImpact The largest price impact to accept, in basis points.
   */
  swapWithPriceImpact(params: SwapWithPriceImpactParams): Promise<{
    instructions: Instruction[];
  }> {
    return swapService.swapWithPriceImpact(this, params);
  }

  /** Swaps an exact input amount. */
  swap(params: SwapParams): Promise<{ instructions: Instruction[] }> {
    return swapService.swap(this, params);
  }

  /** Claims the farming rewards of a position. */
  claimLMReward(
    params: ClaimLMRewardParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimLMReward(this, params);
  }

  /** Claims the farming rewards of several positions. */
  claimAllLMRewards(
    params: ClaimAllLMRewardsParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllLMRewards(this, params);
  }

  /** Changes the activation point of a pool. Only its creator can. */
  setActivationPoint(activationPoint: bigint, creator: TransactionSigner) {
    return poolService.setActivationPoint(this, activationPoint, creator);
  }

  /** Enables or disables a pool. Only a program operator can. */
  setPairStatus(
    enabled: boolean,
    signer: TransactionSigner,
  ): Promise<{ instructions: Instruction[] }> {
    return poolService.setPairStatus(this, enabled, signer);
  }

  /**
   * Claims the swap fees of a position.
   * A wide position takes several claims. A Token 2022 mint with a transfer fee charges it on each one, so when the
   * fee has a maximum, several claims can cost more than one.
   * @param params.binRange Defaults to the full range of the position.
   */
  claimSwapFee(
    params: ClaimSwapFeeParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimSwapFee(this, params);
  }

  /**
   * Claims the swap fees of several positions.
   * Each position takes at least one claim, and a wide one takes several. A Token 2022 mint with a transfer fee
   * charges it on each one, so when the fee has a maximum, several claims can cost more than one.
   */
  claimAllSwapFee(
    params: ClaimAllSwapFeeParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllSwapFee(this, params);
  }

  /** Claims the swap fees and farming rewards of a position. */
  claimAllRewardsByPosition(
    params: ClaimAllRewardsByPositionParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllRewardsByPosition(this, params);
  }

  /**
   * Creates the positions of a token launch between two prices and deposits token X along the curve.
   * A bin whose deposit would be below the program's minimum liquidity is left out, and its amount goes to the last
   * bin.
   * For a Token 2022 mint with a scaled UI amount, pass the unscaled price, not `pricePerTokenScaled`.
   * @param seedAmount In lamports of token X.
   * @param base The signer the position addresses derive from.
   * @param feeOwner The account that can claim the fees of the positions.
   * @param operator The signer that can manage the positions. A withdrawal it makes still goes to the owner.
   * @param lockReleasePoint The timestamp or slot the liquidity can be withdrawn from.
   * @param shouldSeedPositionOwner Sends 1 lamport of token X to the owner, who has to hold some.
   * @param throwOnBinBelowMinimumLiquidity Throws for a bin below the minimum liquidity instead of leaving it out.
   * @returns Groups of instructions to send in order: token accounts, then bin arrays and positions, then deposits.
   * The transactions of one group can be sent in parallel.
   * @throws If the amount for the last bin is below the minimum liquidity.
   */
  seedLiquidity(
    owner: Address,
    seedAmount: bigint,
    curvature: number,
    minPrice: number,
    maxPrice: number,
    base: TransactionSigner,
    payer: TransactionSigner,
    feeOwner: Address,
    operator: TransactionSigner,
    lockReleasePoint: bigint,
    shouldSeedPositionOwner?: boolean,
    throwOnBinBelowMinimumLiquidity?: boolean,
  ): Promise<SeedLiquidityResponse> {
    return seedLiquidityService.seedLiquidity(
      this,
      owner,
      seedAmount,
      curvature,
      minPrice,
      maxPrice,
      base,
      payer,
      feeOwner,
      operator,
      lockReleasePoint,
      shouldSeedPositionOwner,
      throwOnBinBelowMinimumLiquidity,
    );
  }

  /**
   * Creates the position of a token launch in one bin and deposits token X into it. Split over several transactions,
   * the instructions have to land in order.
   * For a Token 2022 mint with a scaled UI amount, pass the unscaled price, not `pricePerTokenScaled`.
   * @param base The signer the position address derives from.
   * @param seedAmount In lamports of token X.
   * @param roundingUp Rounds the price up to the next bin instead of down.
   * @param feeOwner The account that can claim the fees of the position.
   * @param operator The signer that can manage the position. A withdrawal it makes still goes to the owner.
   * @param lockReleasePoint The timestamp or slot the liquidity can be withdrawn from.
   * @param shouldSeedPositionOwner Sends 1 lamport of token X to the owner, who has to hold some.
   */
  seedLiquiditySingleBin(
    payer: TransactionSigner,
    base: TransactionSigner,
    seedAmount: bigint,
    price: number,
    roundingUp: boolean,
    positionOwner: Address,
    feeOwner: Address,
    operator: TransactionSigner,
    lockReleasePoint: bigint,
    shouldSeedPositionOwner?: boolean,
  ): Promise<SeedLiquiditySingleBinResponse> {
    return seedLiquidityService.seedLiquiditySingleBin(
      this,
      payer,
      base,
      seedAmount,
      price,
      roundingUp,
      positionOwner,
      feeOwner,
      operator,
      lockReleasePoint,
      shouldSeedPositionOwner,
    );
  }

  /** Creates the bin arrays that do not exist yet. */
  initializeBinArrays(binArrayIndexes: bigint[], funder: TransactionSigner) {
    return binsService.initializeBinArrays(this, binArrayIndexes, funder);
  }

  /**
   * Creates a position for an owner, managed by an operator. A withdrawal the operator makes still goes to the owner.
   * @param params.positionWidth The number of bins, counted up from `lowerBinId`.
   * @param params.base The signer the position address derives from.
   * @param params.feeOwner The account that can claim the fees of the position.
   * @param params.lockReleasePoint The timestamp or slot the liquidity can be withdrawn from.
   */
  initializePositionByOperator(
    params: InitializePositionByOperatorParams,
  ): Promise<{ instructions: Instruction[] }> {
    return positionService.initializePositionByOperator(this, params);
  }

  /** Claims the swap fees and farming rewards of several positions. */
  claimAllRewards(
    params: ClaimAllRewardsParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllRewards(this, params);
  }

  /** Checks that there is no liquidity between the active bin and the market price, which `syncWithMarketPrice` needs. */
  canSyncWithMarketPrice(
    marketPrice: number,
    activeBinId: number,
  ): Promise<boolean> {
    return swapService.canSyncWithMarketPrice(this, marketPrice, activeBinId);
  }

  /** Moves the active bin to the market price, when no liquidity is in between. */
  syncWithMarketPrice(marketPrice: number, owner: TransactionSigner) {
    return swapService.syncWithMarketPrice(this, marketPrice, owner);
  }

  /** Returns the price of the highest bin with token X in the given bin arrays, or null when there is none. */
  getMaxPriceInBinArrays(
    binArrayAccounts: BinArrayAccount[],
  ): Promise<string | null> {
    return binsService.getMaxPriceInBinArrays(this, binArrayAccounts);
  }

  /** Checks whether the pool is disabled or not open yet for `swapInitiator`. */
  public isSwapDisabled(swapInitiator: Address) {
    if (this.lbPair.status == PairStatus.Disabled) {
      return true;
    }

    if (
      this.lbPair.pairType == PairType.Permissioned ||
      this.lbPair.pairType == PairType.CustomizablePermissionless
    ) {
      const currentPoint =
        this.lbPair.activationType == ActivationType.Slot
          ? this.clock.slot
          : this.clock.unixTimestamp;

      const preActivationSwapPoint =
        this.lbPair.activationPoint - this.lbPair.preActivationDuration;

      const activationPoint =
        this.lbPair.preActivationSwapAddress !== DEFAULT_ADDRESS &&
        this.lbPair.preActivationSwapAddress === swapInitiator
          ? preActivationSwapPoint
          : this.lbPair.activationPoint;

      if (currentPoint < activationPoint) {
        return true;
      }
    }

    return false;
  }

  /**
   * Removes empty bins from one side of a position.
   * @param length The number of bins to remove.
   * @param allowParallelExecution Builds transactions that can be sent in parallel.
   * @returns One group of instructions per resize, or none when there is nothing to remove.
   */
  decreasePositionLength(
    position: Address,
    side: ResizeSide,
    length: number,
    owner: TransactionSigner,
    allowParallelExecution?: boolean,
  ) {
    return positionService.decreasePositionLength(
      this,
      position,
      side,
      length,
      owner,
      allowParallelExecution,
    );
  }

  /**
   * Adds bins to one side of a position, up to 1400 in total.
   * @param length The number of bins to add.
   * @param allowParallelExecution Builds transactions that can be sent in parallel.
   */
  increasePositionLength(
    position: Address,
    side: ResizeSide,
    length: number,
    funder: TransactionSigner,
    owner: TransactionSigner,
    allowParallelExecution?: boolean,
  ) {
    return positionService.increasePositionLength(
      this,
      position,
      side,
      length,
      funder,
      owner,
      allowParallelExecution,
    );
  }

  /**
   * Simulates withdrawing from a position and depositing again around the active bin.
   * @param xWithdrawBps The share of token X to withdraw, in basis points.
   * @param yWithdrawBps The share of token Y to withdraw, in basis points.
   */
  simulateRebalancePositionWithBalancedStrategy(
    positionAddress: Address,
    positionData: PositionData,
    strategy: StrategyType,
    topUpAmountX: bigint,
    topUpAmountY: bigint,
    xWithdrawBps: number,
    yWithdrawBps: number,
  ) {
    return rebalanceService.simulateRebalancePositionWithBalancedStrategy(
      this,
      positionAddress,
      positionData,
      strategy,
      topUpAmountX,
      topUpAmountY,
      xWithdrawBps,
      yWithdrawBps,
    );
  }

  /**
   * Simulates a rebalance with your own deposits and withdrawals. For a preset strategy, use
   * `simulateRebalancePositionWithBalancedStrategy`.
   */
  simulateRebalancePosition(
    positionAddress: Address,
    positionData: PositionData,
    shouldClaimFee: boolean,
    shouldClaimReward: boolean,
    deposits: RebalanceWithDeposit[],
    withdraws: RebalanceWithWithdraw[],
  ): Promise<
    RebalancePositionResponse & RebalancePositionBinArrayRentalCostQuote
  > {
    return rebalanceService.simulateRebalancePosition(
      this,
      positionAddress,
      positionData,
      shouldClaimFee,
      shouldClaimReward,
      deposits,
      withdraws,
    );
  }

  /**
   * Rebalances a position as simulated.
   * @param rebalancePositionResponse The result of `simulateRebalancePosition`.
   * @param maxActiveBinSlippage How many bins the active bin may move. The existing bin arrays within that many bins
   * of the range are passed as well, which adds accounts to the transaction.
   * @param rentPayer Pays the rent of the position and of every account the rebalance creates. Defaults to the owner.
   * @param slippage The tolerance on the token amounts, in percent. Defaults to 100.
   */
  rebalancePosition(
    rebalancePositionResponse: RebalancePositionResponse,
    maxActiveBinSlippage: number,
    owner: TransactionSigner,
    rentPayer?: TransactionSigner,
    slippage?: number,
  ) {
    return rebalanceService.rebalancePosition(
      this,
      rebalancePositionResponse,
      maxActiveBinSlippage,
      owner,
      rentPayer,
      slippage,
    );
  }

  /** Creates a position without liquidity that is wider than the default, growing it as needed. */
  createExtendedEmptyPosition(
    lowerBinid: number,
    upperBinId: number,
    position: TransactionSigner,
    owner: TransactionSigner,
  ) {
    return positionService.createExtendedEmptyPosition(
      this,
      lowerBinid,
      upperBinId,
      position,
      owner,
    );
  }

  /**
   * Lets anyone claim the fees of a position to its owner.
   * They can do so as often as they like and for part of the range. A Token 2022 mint with a transfer fee charges it
   * on each claim, so when the fee has a maximum, many small claims cost the owner more than one.
   */
  enablePositionPermissionlessClaimFee(
    params: EnablePositionPermissionlessClaimFeeParams,
  ) {
    return positionService.enablePositionPermissionlessClaimFee(this, params);
  }

  /**
   * Places a limit order.
   * The existing bin arrays within `maxActiveBinSlippage` bins of the order are passed as well, which adds accounts to
   * the transaction.
   * @param params.payer Pays the rent of the accounts that are created.
   * @param params.sender Owns the token account that funds the order.
   * @param params.params.relativeBin When set, the bin IDs are offsets from the active bin.
   */
  placeLimitOrder(
    params: PlaceLimitOrderParams,
  ): Promise<{ instructions: Instruction[] }> {
    return limitOrderService.placeLimitOrder(this, params);
  }

  /** Cancels bins of a limit order and returns the tokens to the owner. */
  cancelLimitOrder(params: CancelLimitOrderParams) {
    return limitOrderService.cancelLimitOrder(this, params);
  }

  /**
   * Closes a limit order when it has no bins left, and does nothing otherwise.
   * @param params.rentReceiver Receives the rent of the account.
   */
  closeLimitOrderIfEmpty(params: CloseLimitOrderIfEmptyParams) {
    return limitOrderService.closeLimitOrderIfEmpty(this, params);
  }

  /** Updates the volatility accumulator in `vParameter` for the given active bin. */
  static updateVolatilityAccumulator(
    vParameter: vParameters,
    sParameter: sParameters,
    activeId: number,
  ) {
    return quoteService.updateVolatilityAccumulator(
      vParameter,
      sParameter,
      activeId,
    );
  }

  /** Updates the volatility and index references in `vParameter`, as a swap at `currentTimestamp` would. */
  static updateReference(
    activeId: number,
    vParameter: vParameters,
    sParameter: sParameters,
    currentTimestamp: number,
  ) {
    return quoteService.updateReference(
      activeId,
      vParameter,
      sParameter,
      currentTimestamp,
    );
  }

  /**
   * Returns the transfer hook accounts for moving token X and token Y between the pool and the token accounts of
   * `owner`.
   * An instruction that can move a token either way needs "both".
   */
  getTransferHookAccounts(
    owner: Address,
    directionX: TransferDirection,
    directionY: TransferDirection,
  ): Promise<{
    slices: RemainingAccountsInfoSlice[];
    accounts: AccountMeta[];
  }> {
    return transferHookService.getTransferHookAccounts(
      this,
      owner,
      directionX,
      directionY,
    );
  }

  /**
   * @deprecated Use `getTransferHookAccounts`. These accounts do not fit a transfer hook whose accounts depend on the
   * transfer.
   */
  getPotentialToken2022IxDataAndAccounts(
    actionType: ActionType,
    rewardIndex?: number,
  ): { slices: RemainingAccountsInfoSlice[]; accounts: AccountMeta[] } {
    return transferHookService.getPotentialToken2022IxDataAndAccounts(
      this,
      actionType,
      rewardIndex,
    );
  }

  /** Fetches the oracle, which answers time-weighted average price queries. */
  getOracle(): Promise<IDynamicOracle> {
    return oracleService.getOracle(this);
  }

  /**
   * Adds observations to the oracle, so that it covers a longer time.
   * @param lengthToAdd The number of observations to add.
   */
  increaseOracleLength(
    lengthToAdd: bigint,
    funder: TransactionSigner,
  ): Promise<{ instructions: Instruction[] }> {
    return oracleService.increaseOracleLength(this, lengthToAdd, funder);
  }
}
