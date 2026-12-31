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

  /** Static public method */

  /**
   * The function `getLbPairs` retrieves a list of LB pair accounts using an RPC and optional
   * parameters.
   * @param {DlmmRpc} rpc - The `rpc` parameter is the RPC used to read from the Solana blockchain
   * network.
   * @param {Opt} [opt] - The `opt` parameter is an optional object that contains additional options
   * for the function. It can have the following properties:
   * @returns The function `getLbPairs` returns a Promise that resolves to an array of
   * `LbPairAccount` objects.
   */
  static getLbPairs(rpc: DlmmRpc, opt?: Opt): Promise<LbPairAccount[]> {
    return poolService.getLbPairs(rpc, opt);
  }

  /**
   * Retrieves the public key of a LB pair if it exists. This function expect the RPC have getProgramAccounts RPC method enabled.
   * @param rpc The RPC of the Solana cluster.
   * @param tokenX The mint address of token X.
   * @param tokenY The mint address of token Y.
   * @param binStep The bin step of the LB pair.
   * @param baseFactor The base factor of the LB pair.
   * @param baseFeePowerFactor The base fee power factor of the LB pair. It allow small bin step to have bigger fee rate.
   * @param concreteFunctionType The concrete function type of the LB pair. If not provided, a pair created from an indexed preset parameter has to be limit order and any other pair can be of any type.
   * @param collectFeeMode The collect fee mode of the LB pair. If not provided, a pair created from an indexed preset parameter has to be input only and any other pair can have any mode.
   * @param opt Optional parameters.
   * @returns The public key of the LB pair if it exists, or null.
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

  /**
   * The `create` function is a static method that creates a new instance of the `DLMM` class
   * @param {DlmmRpc} rpc - The `rpc` parameter is the RPC used to read from the Solana blockchain
   * network.
   * @param {Address} dlmm - The Address of LB Pair.
   * @param {Opt} [opt] - The `opt` parameter is an optional object that can contain additional options
   * for the `create` function. It has the following properties:
   * @returns The `create` function returns a `Promise` that resolves to a `DLMM` object.
   */
  static async create(rpc: DlmmRpc, dlmm: Address, opt?: Opt): Promise<DLMM> {
    const [pool] = await DLMM.createMultiple(rpc, [dlmm], opt);
    return pool;
  }

  /**
   * Similar to `create` function, but it accept multiple lbPairs to be initialized.
   * @param {DlmmRpc} rpc - The `rpc` parameter is the RPC used to read from the Solana blockchain
   * network.
   * @param dlmmList - An Array of Address of LB Pairs.
   * @param {Opt} [opt] - An optional parameter of type `Opt`.
   * @returns The function `createMultiple` returns a Promise that resolves to an array of `DLMM`
   * objects.
   */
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

  /**
   * The `getAllPresetParameters` function retrieves all preset parameter accounts
   * for the given DLMM program.
   *
   * @param {DlmmRpc} rpc - The RPC of the Solana cluster.
   * @param {Opt} [opt] - The optional parameters for the function.
   *
   * @returns A promise that resolves to an object containing the preset parameter
   * accounts, with the following properties:
   * - `presetParameter`: The preset parameter accounts for the original `PresetParameter` struct.
   * - `presetParameter2`: The preset parameter accounts for the `PresetParameter2` struct.
   */
  static getAllPresetParameters(rpc: DlmmRpc, opt?: Opt) {
    return poolService.getAllPresetParameters(rpc, opt);
  }

  /**
   * The function `getAllLbPairPositionsByUser` retrieves all liquidity pool pair positions for a given
   * user.
   * @param {DlmmRpc} rpc - The `rpc` parameter is the RPC used to read from the Solana blockchain.
   * @param {Address} userPubKey - The user's wallet public key.
   * @param {Opt} [opt] - An optional object that contains additional options for the function.
   * @param {GetPositionsOpt} [getPositionsOpt] - Optional settings for chunked position fetching
   * @returns The function `getAllLbPairPositionsByUser` returns a `Promise` that resolves to a `Map`
   * object. The `Map` object contains key-value pairs, where the key is a string representing the LB
   * Pair account, and the value is an object of PositionInfo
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
   * The function `getPositionsByUserAndTokenAddress` retrieves all of a user's positions across every
   * DLMM pool that includes the given token mint as either the X or Y token.
   * @param {DlmmRpc} rpc - The `rpc` parameter is the RPC used to read from the Solana blockchain.
   * @param {Address} userPubKey - The user's wallet public key.
   * @param {Address} tokenMint - The token mint used to filter pools. Only positions in pools whose
   * `tokenXMint` or `tokenYMint` matches this mint are returned.
   * @param {Opt} [opt] - An optional object that contains additional options for the function.
   * @param {GetPositionsOpt} [getPositionsOpt] - Optional settings for chunked position fetching
   * @returns The function `getPositionsByUserAndTokenAddress` returns a `Promise` that resolves to a
   * `Map` object. The `Map` object contains key-value pairs, where the key is a string representing the
   * LB Pair account, and the value is an object of PositionInfo. Only pools containing `tokenMint` are
   * included.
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
   * The function `getLimitOrdersByUserAndTokenAddress` retrieves all of a user's limit orders across
   * every DLMM pool that includes the given token mint as either the X or Y token.
   * @param {DlmmRpc} rpc - The `rpc` parameter is the RPC used to read from the Solana blockchain.
   * @param {Address} userPubKey - The user's wallet public key.
   * @param {Address} tokenMint - The token mint used to filter pools. Only limit orders in pools
   * whose `tokenXMint` or `tokenYMint` matches this mint are returned.
   * @param {Opt} [opt] - An optional object that contains additional options for the function.
   * @returns The function `getLimitOrdersByUserAndTokenAddress` returns a `Promise` that resolves to a
   * `Map` object keyed by LB Pair account (base58), where each value is a `LimitOrderInfo` containing
   * the LB pair state, token reserves, and the parsed limit orders for that pool.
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

  public static getPricePerLamport(
    tokenXDecimal: number,
    tokenYDecimal: number,
    price: number,
  ): string {
    return getPricePerLamport(tokenXDecimal, tokenYDecimal, price);
  }

  public static getBinIdFromPrice(
    price: string | number | Decimal,
    binStep: number,
    min: boolean,
  ): number {
    return getBinIdFromPrice(price, binStep, min);
  }

  /**
   * The function `getLbPairLockInfo` retrieves all pair positions that has locked liquidity.
   * @param {number} [lockDurationOpt] - An optional value indicating the minimum position lock duration that the function should return.
   * Depending on the lbPair activationType, the param should be a number of seconds or a number of slots.
   * @param {GetPositionsOpt} [getPositionsOpt] - Optional settings for chunked position fetching
   * @returns The function `getLbPairLockInfo` returns a `Promise` that resolves to a `PairLockInfo`
   * object. The `PairLockInfo` object contains an array of `PositionLockInfo` objects.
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

  /** Public methods */

  /**
   * Create a new customizable permissionless pair. Support both token and token 2022.
   * @param rpc The RPC of the Solana cluster.
   * @param binStep The bin step for the pair.
   * @param tokenX The mint of the first token.
   * @param tokenY The mint of the second token.
   * @param activeId The ID of the initial active bin. Represent the starting price.
   * @param feeBps The fee rate for swaps in the pair, in basis points.
   * @param activationType The type of activation for the pair.
   * @param hasAlphaVault Whether the pair has an alpha vault.
   * @param creatorKey The signer of the creator of the pair.
   * @param activationPoint The timestamp at which the pair will be activated.
   * @param creatorPoolOnOffControl Whether the creator has control over enable or disable the pool.
   * @params concreteFunctionType The concrete function type of the pair. Default to limit order if not provided. The program rejects liquidity mining for new pairs.
   * @params collectFeeMode The collect fee mode of the pair, input only or only token Y. Default to input only if not provided.
   * @param opt An options object.
   * @returns The instructions that create the pair.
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
   * Create a new customizable permissionless pair. Support only token program.
   * @param rpc The RPC of the Solana cluster.
   * @param binStep The bin step for the pair.
   * @param tokenX The mint of the first token.
   * @param tokenY The mint of the second token.
   * @param activeId The ID of the initial active bin. Represent the starting price.
   * @param feeBps The fee rate for swaps in the pair, in basis points.
   * @param activationType The type of activation for the pair.
   * @param hasAlphaVault Whether the pair has an alpha vault.
   * @param creatorKey The signer of the creator of the pair.
   * @param activationPoint The timestamp at which the pair will be activated.
   * @param creatorPoolOnOffControl Whether the creator has control over enable or disable the pool.
   * @params concreteFunctionType The concrete function type of the pair. Default to limit order if not provided. The program rejects liquidity mining for new pairs.
   * @params collectFeeMode The collect fee
   * @param opt An options object.
   * @returns The instructions that create the pair.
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
   * Create a new liquidity pair. Support only token program.
   * @param rpc The RPC of the Solana cluster.
   * @param funder The signer of the funder of the pair.
   * @param tokenX The mint of the first token.
   * @param tokenY The mint of the second token.
   * @param binStep The bin step for the pair.
   * @param baseFactor The base factor for the pair.
   * @param presetParameter The public key of the preset parameter account.
   * @param activeId The ID of the initial active bin. Represent the starting price.
   * @param opt An options object.
   * @returns The instructions that create the pair.
   * @throws If the pair already exists.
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
   * Create a new liquidity pair. Support both token and token2022 program.
   * @param rpc The RPC of the Solana cluster.
   * @param funder The signer of the funder of the pair.
   * @param tokenX The mint of the first token.
   * @param tokenY The mint of the second token.
   * @param presetParameter The public key of the preset parameter account.
   * @param activeId The ID of the initial active bin. Represent the starting price.
   * @param opt An options object.
   * @returns The instructions that create the pair.
   * @throws If the pair already exists.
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

  /**
   * The function `refetchStates` retrieves and updates various states and data related to bin arrays
   * and lb pairs.
   */
  public async refetchStates(): Promise<void> {
    Object.assign(this, await refetchPoolState(this));
  }

  /**
   * Set the status of a permissionless LB pair to either enabled or disabled. This require pool field `creator_pool_on_off_control` to be true and type `CustomizablePermissionless`.
   * Pool creator can enable/disable the pair anytime before the pool is opened / activated. Once the pool activation time is passed, the pool creator can only enable the pair.
   * Useful for token launches which do not have fixed activation time.
   * @param enable If true, the pair will be enabled. If false, the pair will be disabled.
   * @param creator The signer of the pool creator.
   * @returns a Promise that resolves to the instructions.
   */
  setPairStatusPermissionless(enable: boolean, creator: TransactionSigner) {
    return poolService.setPairStatusPermissionless(this, enable, creator);
  }

  /**
   * The function `getBinArrays` returns an array of `BinArrayAccount` objects
   * @returns a Promise that resolves to an array of BinArrayAccount objects.
   */
  getBinArrays(): Promise<BinArrayAccount[]> {
    return binsService.getBinArrays(this);
  }

  /**
   * The function `getBinArrayAroundActiveBin` retrieves a specified number of `BinArrayAccount`
   * objects from the blockchain, based on the active bin and its surrounding bin arrays.
   * @param
   *    swapForY - The `swapForY` parameter is a boolean value that indicates whether the swap is using quote token as input.
   *    [count=4] - The `count` parameter is the number of bin arrays to retrieve on left and right respectively. By default, it is set to 4.
   * @returns an array of `BinArrayAccount` objects.
   */
  getBinArrayForSwap(
    swapForY: boolean,
    count?: number,
  ): Promise<BinArrayAccount[]> {
    return binsService.getBinArrayForSwap(this, swapForY, count);
  }

  /**
   * The function `calculateFeeInfo` calculates the base fee rate percentage and maximum fee rate percentage
   * given the base factor, bin step, and optional base fee power factor.
   * @param baseFactor - The base factor of the pair.
   * @param binStep - The bin step of the pair.
   * @param baseFeePowerFactor - Optional parameter to allow small bin step to have bigger fee rate. Default to 0.
   * @returns an object of type `Omit<FeeInfo, "protocolFeePercentage">` with the following properties: baseFeeRatePercentage and maxFeeRatePercentage.
   */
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

  /**
   * The function `getFeeInfo` calculates and returns the base fee rate percentage, maximum fee rate
   * percentage, and protocol fee percentage.
   * @returns an object of type `FeeInfo` with the following properties: baseFeeRatePercentage, maxFeeRatePercentage, and protocolFeePercentage.
   */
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

  /**
   * The function calculates and returns a dynamic fee
   * @returns a Decimal value representing the dynamic fee.
   */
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

  /**
   * The function `getEmissionRate` returns the emission rates for two rewards.
   * @returns an object of type `EmissionRate`. The object has two properties: `rewardOne` and
   * `rewardTwo`, both of which are of type `Decimal`.
   */
  public getEmissionRate(): EmissionRate {
    const now = Number(this.clock.unixTimestamp);
    const [rewardOneEmissionRate, rewardTwoEmissionRate] =
      this.lbPair.rewardInfos.map(({ rewardRate, rewardDurationEnd }) =>
        now > Number(rewardDurationEnd) ? undefined : rewardRate,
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
  /**
   * The function `getBinsAroundActiveBin` retrieves a specified number of bins to the left and right
   * of the active bin and returns them along with the active bin ID.
   * @param {number} numberOfBinsToTheLeft - The parameter `numberOfBinsToTheLeft` represents the
   * number of bins to the left of the active bin that you want to retrieve. It determines how many
   * bins you want to include in the result that are positioned to the left of the active bin.
   * @param {number} numberOfBinsToTheRight - The parameter `numberOfBinsToTheRight` represents the
   * number of bins to the right of the active bin that you want to retrieve.
   * @returns an object with two properties: "activeBin" and "bins". The value of "activeBin" is the
   * value of "this.lbPair.activeId", and the value of "bins" is the result of calling the "getBins"
   * function with the specified parameters.
   */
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
   * The function `getBinsBetweenMinAndMaxPrice` retrieves a list of bins within a specified price
   * range.
   * @param {number} minPrice - The minimum price value for filtering the bins.
   * @param {number} maxPrice - The `maxPrice` parameter is the maximum price value that you want to
   * use for filtering the bins.
   * @returns an object with two properties: "activeBin" and "bins". The value of "activeBin" is the
   * active bin ID of the lbPair, and the value of "bins" is an array of BinLiquidity objects.
   *
   * WARNING (Token-2022 ScaledUiAmount):: `minPrice` and `maxPrice` are treated as
   * unscaled. Passing back a `pricePerTokenScaled` selects the wrong bin range.
   */
  getBinsBetweenMinAndMaxPrice(
    minPrice: number,
    maxPrice: number,
  ): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
    return binsService.getBinsBetweenMinAndMaxPrice(this, minPrice, maxPrice);
  }

  /**
   * The function `getBinsBetweenLowerAndUpperBound` retrieves a list of bins between a lower and upper
   * bin ID and returns the active bin ID and the list of bins.
   * @param {number} lowerBinId - The lowerBinId parameter is a number that represents the ID of the
   * lowest bin.
   * @param {number} upperBinId - The upperBinID parameter is a number that represents the ID of the
   * highest bin.
   * @param {BinArray} [lowerBinArrays] - The `lowerBinArrays` parameter is an optional parameter of
   * type `BinArray`. It represents an array of bins that are below the lower bin ID.
   * @param {BinArray} [upperBinArrays] - The parameter `upperBinArrays` is an optional parameter of
   * type `BinArray`. It represents an array of bins that are above the upper bin ID.
   * @returns an object with two properties: "activeBin" and "bins". The value of "activeBin" is the
   * active bin ID of the lbPair, and the value of "bins" is an array of BinLiquidity objects.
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

  /**
   * The function converts a real price of bin to a lamport value
   * @param {number} price - The `price` parameter is a number representing the price of a token.
   * @returns {string} price per Lamport of bin
   */
  public toPricePerLamport(price: number): string {
    return DLMM.getPricePerLamport(
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
      price,
    );
  }

  /**
   * The function converts a price per lamport value to a real price of bin
   * @param {number} pricePerLamport - The parameter `pricePerLamport` is a number representing the
   * price per lamport.
   * @returns {string} real price of bin
   */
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

  /**
   * Scaled version of {@link toPricePerLamport}. The function removes the pair's scale factor
   * before it converts the price to a lamport value. Use this for a price that
   * you read from a scaled field.
   * @param {number} price - a scaled (displayed) price of a token.
   * @returns {string} price per Lamport of bin
   */
  public toPricePerLamportScale(price: number): string {
    const rawPrice = binsService
      .getTokenScale(this)
      .unscalePrice(new Decimal(price));

    return this.toPricePerLamport(rawPrice.toNumber());
  }

  /**
   * Scaled version of {@link fromPricePerLamport}
   * @param {number} pricePerLamport
   * @returns {string} scaled (displayed) real price of bin
   */
  public fromPricePerLamportScale(pricePerLamport: number): string {
    return binsService
      .getTokenScale(this)
      .scalePrice(new Decimal(this.fromPricePerLamport(pricePerLamport)))
      .toString();
  }

  /**
   * The function retrieves the active bin ID and its corresponding price.
   * @returns an object with two properties: "binId" which is a number, and "price" which is a string.
   */
  getActiveBin(): Promise<BinLiquidity> {
    return binsService.getActiveBin(this);
  }

  /**
   * The function get bin ID based on a given price and a boolean flag indicating whether to
   * round down or up.
   * @param {number} price - The price parameter is a number that represents the price value.
   * @param {boolean} min - The "min" parameter is a boolean value that determines whether to round
   * down or round up the calculated binId. If "min" is true, the binId will be rounded down (floor),
   * otherwise it will be rounded up (ceil).
   * @returns {number} which is the binId calculated based on the given price and whether the minimum
   * value should be used.
   *
   * WARNING (Token-2022 ScaledUiAmount):: `price` is treated as an unscaled price. If
   * you took it from a scaled field such as `BinLiquidity.pricePerTokenScaled`,
   * undo the correction first with {@link toPricePerLamportScale}, or the
   * resulting bin ID will be wrong by the pair's scale factor.
   */
  public getBinIdFromPrice(price: number, min: boolean): number {
    return DLMM.getBinIdFromPrice(price, this.lbPair.binStep, min);
  }

  /**
   * The function `getLimitOrderByUserAndLbPair` retrieves all limit orders for a user in the current LB pair
   * and parses them with on-chain bin array and clock state.
   * @param {Address} userPubKey - The public key of the user who owns the limit orders.
   * @returns A Promise that resolves to an array of parsed limit orders with their public keys.
   */
  getLimitOrderByUserAndLbPair(
    userPubKey: Address,
  ): Promise<ParsedLimitOrderWithPubkey[]> {
    return limitOrderService.getLimitOrderByUserAndLbPair(this, userPubKey);
  }

  /**
   * Fetches and parses a single limit order by address for the current LB pair.
   *
   * This method loads the limit order account, the LB pair state, clock sysvar,
   * and all required bin arrays to produce a parsed limit order view.
   * @param {Address} limitOrder - The public key of the limit order account.
   * @returns A Promise that resolves to the parsed limit order with its public key.
   */
  getLimitOrder(limitOrder: Address): Promise<ParsedLimitOrderWithPubkey> {
    return limitOrderService.getLimitOrder(this, limitOrder);
  }

  /**
   * The function `getPositionsByUserAndLbPair` retrieves positions by user and LB pair, including
   * active bin and user positions.
   * @param {Address} [userPubKey] - The `userPubKey` parameter is an optional parameter of type
   * `Address`. It represents the public key of a user. If no `userPubKey` is provided, the function
   * will return an object with an empty `userPositions` array and the active bin information obtained
   * from the `getActive
   * @param {GetPositionsOpt} [getPositionsOpt] - Optional settings for chunked position fetching
   * @returns The function `getPositionsByUserAndLbPair` returns a Promise that resolves to an object
   * with two properties:
   *    - "activeBin" which is an object with two properties: "binId" and "price". The value of "binId"
   *     is the active bin ID of the lbPair, and the value of "price" is the price of the active bin.
   *   - "userPositions" which is an array of Position objects.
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
   * Estimates the cost to extend a position by a specified number of bins. Max position length is 1400
   *
   * The function calculates the rent cost required to expand a position and the cost
   * to create necessary bin arrays for the new position range.
   *
   * @param currentMinBinId - The current minimum bin ID of the position.
   * @param currentMaxBinId - The current maximum bin ID of the position.
   * @param binCountToExpand - The number of bins to add on the upper side of the position.
   * @returns An object containing:
   *   - positionExtendCost: The estimated rent cost in lamports for extending the position.
   *   - binArrayCost: The estimated cost for creating necessary bin arrays.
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

  quoteCreatePosition(params: TQuoteCreatePositionParams) {
    return positionService.quoteCreatePosition(this, params);
  }

  /**
   * Quote the cost to create a limit order
   * @param bins - Array of bin IDs (absolute, or relative offsets from active bin if relativeBin is set) to place limit orders in.
   * @param relativeBin - When set, the `bin.id` in `params.bins` will be treated as relative to the current active bin, which mean bin.id = bin.id + activeId. Otherwise, it will be absolute bin id.
   */
  quoteCreateLimitOrder(params: QuoteCreateLimitOrderParams) {
    return limitOrderService.quoteCreateLimitOrder(this, params);
  }

  /**
   * Creates an empty position and initializes the corresponding bin arrays if needed.
   * @param param0 The settings of the requested new position.
   * @returns A promise that resolves into the instructions for creating the requested position.
   */
  createEmptyPosition(params: CreateEmptyPositionParams) {
    return positionService.createEmptyPosition(this, params);
  }

  /**
   * The function `getPosition` retrieves position information for a given public key and processes it
   * using various data to return a `LbPosition` object.
   * @param {Address} positionPubKey - The `getPosition` function you provided is an asynchronous
   * function that fetches position information based on a given public key. Here's a breakdown of the
   * parameters used in the function:
   * @returns The `getPosition` function returns a Promise that resolves to an object of type
   * `LbPosition`. The object contains the following properties:
   * - `publicKey`: The public key of the position account
   * - `positionData`: Position Object
   * - `version`: The version of the position (in this case, `Position.V2`)
   */
  getPosition(positionPubKey: Address): Promise<LbPosition> {
    return positionService.getPosition(this, positionPubKey);
  }

  /**
   * Creates multiple positions and adds liquidity by strategy. It allow parallel execution of transactions.
   * @param positionKeypairGenerator A function that generates a specified number of keypairs.
   * @param totalXAmount The total amount of token X to be added.
   * @param totalYAmount The total amount of token Y to be added.
   * @param strategy The strategy for adding liquidity.
   * @param owner The owner of the position.
   * @param payer The payer of the transaction.
   * @param slippagePercentage The slippage percentage for adding liquidity.
   * @returns An object with two properties: `initPositionIxs` and `addLiquidityIxs`.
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
   * Creates multiple positions and adds liquidity by strategy without chainsaw issues.
   * @param positionKeypairGenerator A function that generates a specified number of keypairs.
   * @param totalXAmount The total amount of token X to be added.
   * @param totalYAmount The total amount of token Y to be added.
   * @param strategy The strategy for adding liquidity.
   * @param owner The owner of the position.
   * @param payer The payer of the transaction.
   * @param slippagePercentage The slippage percentage for adding liquidity.
   * @returns An object with two properties: `initPositionIxs` and `addLiquidityIxs`.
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
   * Adds liquidity to an existing position using a specified strategy, allowing for chunkable transactions.
   * If adding liquidity to bin out of position range, it will automatically expand.
   * The transactions have to land in the returned order when the deposit reaches bins outside the position.
   *
   * @param {TAddLiquidityParamsByStrategy} params - The parameters required for adding liquidity.
   * @param {TransactionSigner} params.positionPubKey - The position to which liquidity is being added.
   * @param {bigint} params.totalXAmount - The total amount of token X to be added as liquidity.
   * @param {bigint} params.totalYAmount - The total amount of token Y to be added as liquidity.
   * @param {StrategyParameters} params.strategy - The strategy parameters for adding liquidity.
   * @param {TransactionSigner} params.user - The user adding liquidity.
   * @param {number} params.slippage - The slippage percentage allowed for the transaction. The existing bin arrays the active bin can reach within it are passed as well, which adds accounts to the transaction.
   *
   * @returns {Promise<{ instructions: Instruction[] }[]>} A promise that resolves to an array of instruction groups for adding liquidity.
   */

  addLiquidityByStrategyChunkable(
    params: TAddLiquidityParamsByStrategy,
  ): Promise<{ instructions: Instruction[] }[]> {
    return liquidityService.addLiquidityByStrategyChunkable(this, params);
  }

  /**
   * The function `initializePositionAndAddLiquidityByStrategy` function is used to initializes a position and adds liquidity
   * @param {TInitializePositionAndAddLiquidityParamsByStrategy}
   *    - `positionPubKey`: The public key of the position account. (usually use `generateKeyPairSigner()`)
   *    - `totalXAmount`: The total amount of token X to be added to the liquidity pool.
   *    - `totalYAmount`: The total amount of token Y to be added to the liquidity pool.
   *    - `strategy`: The strategy parameters to be used for the liquidity pool (Can use `calculateStrategyParameter` to calculate).
   *    - `user`: The public key of the user account.
   *    - `slippage`: The slippage percentage to be used for the liquidity pool.
   * @returns {Promise<{ instructions: Instruction[] }>} The function `initializePositionAndAddLiquidityByStrategy` returns a `Promise` that
   * resolves to a single `{ instructions }` object.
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
   * @deprecated Use `initializePositionAndAddLiquidityByStrategy` instead which support both token and token2022.
   * The function `initializePositionAndAddLiquidityByWeight` function is used to initializes a position and adds liquidity
   * @param {TInitializePositionAndAddLiquidityParams}
   *    - `positionPubKey`: The public key of the position account. (usually use `generateKeyPairSigner()`)
   *    - `totalXAmount`: The total amount of token X to be added to the liquidity pool.
   *    - `totalYAmount`: The total amount of token Y to be added to the liquidity pool.
   *    - `xYAmountDistribution`: An array of objects of type `XYAmountDistribution` that represents (can use `calculateSpotDistribution`, `calculateBidAskDistribution` & `calculateNormalDistribution`)
   *    - `user`: The public key of the user account.
   *    - `slippage`: The slippage percentage to be used for the liquidity pool.
   * @returns {Promise<{ instructions: Instruction[] }|{ instructions: Instruction[] }[]>} The function `initializePositionAndAddLiquidityByWeight` returns a `Promise` that
   * resolves to either a single `{ instructions }` object (if less than 26bin involved) or an array of `{ instructions }` objects.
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
   * The `addLiquidityByStrategy` function is used to add liquidity to existing position
   * @param {TAddLiquidityParamsByStrategy}
   *    - `positionPubKey`: The public key of the position account. (usually use `generateKeyPairSigner()`)
   *    - `totalXAmount`: The total amount of token X to be added to the liquidity pool.
   *    - `totalYAmount`: The total amount of token Y to be added to the liquidity pool.
   *    - `strategy`: The strategy parameters to be used for the liquidity pool (Can use `calculateStrategyParameter` to calculate).
   *    - `user`: The public key of the user account.
   *    - `slippage`: The slippage percentage to be used for the liquidity pool.
   * @returns {Promise<{ instructions: Instruction[] }>} The function `addLiquidityByWeight` returns a `Promise` that resolves to either a single
   * `{ instructions }` object
   */
  addLiquidityByStrategy(params: TAddLiquidityParamsByStrategy): Promise<{
    instructions: Instruction[];
  }> {
    return liquidityService.addLiquidityByStrategy(this, params);
  }

  /**
   * The `addLiquidityByWeight2` function is used to add liquidity to existing position
   * @param {TAddLiquidityParams}
   *    - `positionPubKey`: The public key of the position account. (usually use `generateKeyPairSigner()`)
   *    - `totalXAmount`: The total amount of token X to be added to the liquidity pool.
   *    - `totalYAmount`: The total amount of token Y to be added to the liquidity pool.
   *    - `xYAmountDistribution`: An array of objects of type `XYAmountDistribution` that represents (can use `calculateSpotDistribution`, `calculateBidAskDistribution` & `calculateNormalDistribution`)
   *    - `user`: The public key of the user account.
   *    - `slippage`: The slippage percentage to be used for the liquidity pool.
   *    - `binPerChunk`: The number of bins per chunk when chunking into multiple transactions
   * @returns {Promise<{ instructions: Instruction[] }[]>} The function `addLiquidityByWeight2` returns a `Promise` that resolves to instruction groups
   */
  addLiquidityByWeight2(
    params: TAddLiquidityParams,
    binPerChunk?: number,
  ): Promise<{ instructions: Instruction[] }[]> {
    return liquidityService.addLiquidityByWeight2(this, params, binPerChunk);
  }

  /**
   * @deprecated Use `addLiquidityByStrategy` instead which support both token and token2022.
   * The `addLiquidityByWeight` function is used to add liquidity to existing position
   * @param {TAddLiquidityParams}
   *    - `positionPubKey`: The public key of the position account. (usually use `generateKeyPairSigner()`)
   *    - `totalXAmount`: The total amount of token X to be added to the liquidity pool.
   *    - `totalYAmount`: The total amount of token Y to be added to the liquidity pool.
   *    - `xYAmountDistribution`: An array of objects of type `XYAmountDistribution` that represents (can use `calculateSpotDistribution`, `calculateBidAskDistribution` & `calculateNormalDistribution`)
   *    - `user`: The public key of the user account.
   *    - `slippage`: The slippage percentage to be used for the liquidity pool.
   * @returns {Promise<{ instructions: Instruction[] }|{ instructions: Instruction[] }[]>} The function `addLiquidityByWeight` returns a `Promise` that resolves to either a single
   * `{ instructions }` object (if less than 26bin involved) or an array of `{ instructions }` objects.
   */
  addLiquidityByWeight(
    params: TAddLiquidityParams,
  ): Promise<
    { instructions: Instruction[] } | { instructions: Instruction[] }[]
  > {
    return liquidityService.addLiquidityByWeight(this, params);
  }

  /**
   * The `removeLiquidity` function is used to remove liquidity from a position,
   * with the option to claim rewards and close the position.
   * @param
   *    - `user`: The public key of the user account.
   *    - `position`: The public key of the position account.
   *    - `fromBinId`: The ID of the starting bin to remove liquidity from. Must within position range.
   *    - `toBinId`: The ID of the ending bin to remove liquidity from. Must within position range.
   *    - `liquiditiesBpsToRemove`: An array of numbers (percentage) that represent the liquidity to remove from each bin.
   *    - `shouldClaimAndClose`: A boolean flag that indicates whether to claim rewards and close the position.
   *    - `skipUnwrapSOL`: A boolean flag that indicates whether to skip unwrapping SOL. Enable this when using zap-sdk to ensure accuracy in SOL zap out amount when SOL is in token
   * @returns {Promise<{ instructions: Instruction[] }[]>}
   */
  removeLiquidity(
    params: RemoveLiquidityParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return liquidityService.removeLiquidity(this, params);
  }

  /**
   * The `closePositionIfEmpty` function closes a position if it is empty. Else, it does nothing.
   */
  closePositionIfEmpty(
    params: ClosePositionIfEmptyParams,
  ): Promise<{ instructions: Instruction[] }> {
    return positionService.closePositionIfEmpty(this, params);
  }

  /**
   * The `closePosition` function closes a position
   * @param
   *    - `owner`: The owner of the position.
   *    - `position`: The public key of the position account.
   * @returns {Promise<{ instructions: Instruction[] }>}
   */
  closePosition(
    params: ClosePositionParams,
  ): Promise<{ instructions: Instruction[] }> {
    return positionService.closePosition(this, params);
  }

  /**
   * The `swapQuoteExactOut` function returns a quote for a swap
   * @param
   *    - `outAmount`: Amount of lamport to swap out
   *    - `swapForY`: Swap token X to Y when it is true, else reversed.
   *    - `allowedSlippage`: Allowed slippage for the swap. Expressed in BPS. To convert from slippage percentage to BPS unit: SLIPPAGE_PERCENTAGE * 100
   *    - `maxExtraBinArrays`: Maximum number of extra binArrays to return
   * @returns {SwapQuote}
   *    - `inAmount`: Amount of lamport to swap in
   *    - `outAmount`: Amount of lamport to swap out
   *    - `fee`: Fee amount
   *    - `protocolFee`: Protocol fee amount
   *    - `maxInAmount`: Maximum amount of lamport to swap in
   *    - `binArraysPubkey`: Array of bin arrays involved in the swap
   * @throws {DlmmSdkError}
   *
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
   * The `swapQuote` function returns a quote for a swap
   * @param
   *    - `inAmount`: Amount of lamport to swap in
   *    - `swapForY`: Swap token X to Y when it is true, else reversed.
   *    - `allowedSlippage`: Allowed slippage for the swap. Expressed in BPS. To convert from slippage percentage to BPS unit: SLIPPAGE_PERCENTAGE * 100
   *    - `binArrays`: binArrays for swapQuote.
   *    - `isPartialFill`: Flag to check whether the the swapQuote is partial fill, default = false.
   *    - `maxExtraBinArrays`: Maximum number of extra binArrays to return
   * @returns {SwapQuote}
   *    - `consumedInAmount`: Amount of lamport to swap in
   *    - `outAmount`: Amount of lamport to swap out
   *    - `fee`: Fee amount
   *    - `protocolFee`: Protocol fee amount
   *    - `minOutAmount`: Minimum amount of lamport to swap out
   *    - `priceImpact`: Price impact of the swap
   *    - `binArraysPubkey`: Array of bin arrays involved in the swap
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

  swapExactOut(
    params: SwapExactOutParams,
  ): Promise<{ instructions: Instruction[] }> {
    return swapService.swapExactOut(this, params);
  }

  /**
   * Returns a transaction to be signed and sent by user performing swap.
   * @param {SwapWithPriceImpactParams}
   *    - `inToken`: The public key of the token to be swapped in.
   *    - `outToken`: The public key of the token to be swapped out.
   *    - `inAmount`: The amount of token to be swapped in.
   *    - `priceImpact`: Accepted price impact bps.
   *    - `lbPair`: The public key of the liquidity pool.
   *    - `user`: The public key of the user account.
   *    - `binArraysPubkey`: Array of bin arrays involved in the swap
   * @returns {Promise<{ instructions: Instruction[] }>}
   */
  swapWithPriceImpact(params: SwapWithPriceImpactParams): Promise<{
    instructions: Instruction[];
  }> {
    return swapService.swapWithPriceImpact(this, params);
  }

  /**
   * Returns a transaction to be signed and sent by user performing swap.
   * @param {SwapParams}
   *    - `inToken`: The public key of the token to be swapped in.
   *    - `outToken`: The public key of the token to be swapped out.
   *    - `inAmount`: The amount of token to be swapped in.
   *    - `minOutAmount`: The minimum amount of token to be swapped out.
   *    - `lbPair`: The public key of the liquidity pool.
   *    - `user`: The public key of the user account.
   *    - `binArraysPubkey`: Array of bin arrays involved in the swap
   * @returns {Promise<{ instructions: Instruction[] }>}
   */
  swap(params: SwapParams): Promise<{ instructions: Instruction[] }> {
    return swapService.swap(this, params);
  }

  /**
   * The claimLMReward function is used to claim rewards for a specific position owned by a specific owner.
   * @param
   *    - `owner`: The public key of the owner of the position.
   *    - `position`: The public key of the position account.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Claim LM reward transactions.
   */
  claimLMReward(
    params: ClaimLMRewardParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimLMReward(this, params);
  }

  /**
   * The `claimAllLMRewards` function is used to claim all liquidity mining rewards for a given owner
   * and their positions.
   * @param
   *    - `owner`: The public key of the owner of the positions.
   *    - `positions`: An array of objects of type `PositionData` that represents the positions to claim rewards from.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim LM reward and fees transactions.
   */
  claimAllLMRewards(
    params: ClaimAllLMRewardsParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllLMRewards(this, params);
  }

  setActivationPoint(activationPoint: bigint, creator: TransactionSigner) {
    return poolService.setActivationPoint(this, activationPoint, creator);
  }

  setPairStatus(
    enabled: boolean,
    signer: TransactionSigner,
  ): Promise<{ instructions: Instruction[] }> {
    return poolService.setPairStatus(this, enabled, signer);
  }

  /**
   * The function `claimSwapFee` is used to claim swap fees for a specific position owned by a specific owner.
   * A wide position takes several claims. A Token 2022 mint with a transfer fee charges it on each one, so when the fee has a maximum, several claims can cost more than one.
   * @param
   *    - `owner`: The public key of the owner of the position.
   *    - `position`: The public key of the position account.
   *    - `binRange`: The bin range to claim swap fees for. If not provided, the function claim swap fees for full range.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Claim swap fee transactions.
   */
  claimSwapFee(
    params: ClaimSwapFeeParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimSwapFee(this, params);
  }

  /**
   * The `claimAllSwapFee` function to claim swap fees for multiple positions owned by a specific owner.
   * Each position takes at least one claim, and a wide one takes several. A Token 2022 mint with a transfer fee charges it on each one, so when the fee has a maximum, several claims can cost more than one.
   * @param
   *    - `owner`: The public key of the owner of the positions.
   *    - `positions`: An array of objects of type `PositionData` that represents the positions to claim swap fees from.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim swap fee transactions.
   */
  claimAllSwapFee(
    params: ClaimAllSwapFeeParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllSwapFee(this, params);
  }

  /**
   * The function `claimAllRewardsByPosition` allows a user to claim all rewards for a specific
   * position.
   * @param
   *    - `owner`: The public key of the owner of the position.
   *    - `position`: The public key of the position account.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim reward transactions.
   */
  claimAllRewardsByPosition(
    params: ClaimAllRewardsByPositionParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllRewardsByPosition(this, params);
  }

  /**
   * The `seedLiquidity` function create multiple grouped instructions. The grouped instructions will be [init ata + send lamport for token provde], [initialize bin array + initialize position instructions] and [deposit instruction]. Each grouped instructions can be executed parallelly.
   * @param
   *    - `owner`: The address of the positions owner.
   *    - `seedAmount`: Lamport amount to be seeded to the pool.
   *    - `minPrice`: Start price in UI format
   *    - `maxPrice`: End price in UI format
   *    - `base`: Base key
   *    - `txPayer`: Account rental fee payer
   *    - `feeOwner`: Fee owner key. Default to position owner
   *    - `operator`: Operator key
   *    - `lockReleasePoint`: Timelock. Point (slot/timestamp) the position can withdraw the liquidity,
   *    - `shouldSeedPositionOwner` (optional): Whether to send 1 lamport amount of token X to the position owner to prove ownership.
   *    - `throwOnBinBelowMinimumLiquidity` (optional): Whether to throw when a bin's deposit would be below the program's minimum liquidity, instead of depositing its amount into the last bin.
   * @returns {Promise<SeedLiquidityResponse>}
   *
   * By default, bins whose deposit would be below the program's minimum liquidity are left out, and their amount is deposited into the last bin. The function throws if the amount left for the last bin is itself below the minimum.
   *
   * WARNING (Token-2022 ScaledUiAmount):: `minPrice` and `maxPrice` are treated as
   * unscaled. Passing back a `pricePerTokenScaled` seeds the wrong bin range,
   * which deposits liquidity at prices you did not intend.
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
   * The `seedLiquiditySingleBin` function seed liquidity into a single bin.
   * @param
   *    - `payer`: The signer of the tx payer.
   *    - `base`: Base key
   *    - `seedAmount`: Token X lamport amount to be seeded to the pool.
   *    - `price`: TokenX/TokenY Price in UI format
   *    - `roundingUp`: Whether to round up the price
   *    - `positionOwner`: The owner of the position
   *    - `feeOwner`: Position fee owner
   *    - `operator`: Operator of the position. Operator able to manage the position on behalf of the position owner. However, liquidity withdrawal issue by the operator can only send to the position owner.
   *    - `lockReleasePoint`: The lock release point of the position.
   *    - `shouldSeedPositionOwner` (optional): Whether to send 1 lamport amount of token X to the position owner to prove ownership.
   *
   * The returned instructions need to be executed sequentially if it was separated into multiple transactions.
   * @returns {Promise<SeedLiquiditySingleBinResponse>}
   *
   * WARNING (Token-2022 ScaledUiAmount):: `price` is treated as unscaled. Passing back
   * a `pricePerTokenScaled` seeds the wrong bin.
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

  /**
   * Initializes bin arrays for the given bin array indexes if it wasn't initialized.
   *
   * @param {bigint[]} binArrayIndexes - An array of bin array indexes to initialize.
   * @param {TransactionSigner} funder - The signer of the funder.
   * @return {Promise<Instruction[]>} An array of instructions to initialize the bin arrays.
   */
  initializeBinArrays(binArrayIndexes: bigint[], funder: TransactionSigner) {
    return binsService.initializeBinArrays(this, binArrayIndexes, funder);
  }

  /**
   *
   * @param
   *    - `lowerBinId`: Lower bin ID of the position. This represent the lowest price of the position
   *    - `positionWidth`: Width of the position. This will decide the upper bin id of the position, which represents the highest price of the position. UpperBinId = lowerBinId + positionWidth
   *    - `owner`: Owner of the position.
   *    - `operator`: Operator of the position. Operator able to manage the position on behalf of the position owner. However, liquidity withdrawal issue by the operator can only send to the position owner.
   *    - `base`: Base key
   *    - `feeOwner`: Owner of the fees earned by the position.
   *    - `payer`: Payer for the position account rental.
   *    - `lockReleasePoint`: The lock release point of the position.
   * @returns
   */
  initializePositionByOperator(
    params: InitializePositionByOperatorParams,
  ): Promise<{ instructions: Instruction[] }> {
    return positionService.initializePositionByOperator(this, params);
  }

  /**
   * The `claimAllRewards` function to claim swap fees and LM rewards for multiple positions owned by a specific owner.
   * @param
   *    - `owner`: The signer of the owner of the positions.
   *    - `positions`: An array of objects of type `PositionData` that represents the positions to claim swap fees and LM rewards from.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim swap fee and LM reward instructions.
   */
  claimAllRewards(
    params: ClaimAllRewardsParams,
  ): Promise<{ instructions: Instruction[] }[]> {
    return claimService.claimAllRewards(this, params);
  }

  /**
   * The `canSyncWithMarketPrice` function checks whether `syncWithMarketPrice` would be accepted for the given active bin.
   * @param
   *    - `marketPrice`: The market price to sync with.
   *    - `activeBinId`: The active bin id of the pair.
   * @returns {Promise<boolean>} True when there is no liquidity between the active bin and the market price bin.
   */
  canSyncWithMarketPrice(
    marketPrice: number,
    activeBinId: number,
  ): Promise<boolean> {
    return swapService.canSyncWithMarketPrice(this, marketPrice, activeBinId);
  }

  /**
   * The `syncWithMarketPrice` function is used to sync the liquidity pool with the market price.
   * @param
   *    - `marketPrice`: The market price to sync with.
   *    - `owner`: The signer of the owner of the liquidity pool.
   * @returns {Promise<{ instructions: Instruction[] }>}
   */
  syncWithMarketPrice(marketPrice: number, owner: TransactionSigner) {
    return swapService.syncWithMarketPrice(this, marketPrice, owner);
  }

  getMaxPriceInBinArrays(
    binArrayAccounts: BinArrayAccount[],
  ): Promise<string | null> {
    return binsService.getMaxPriceInBinArrays(this, binArrayAccounts);
  }

  /**
   *
   * @param swapInitiator Address of the swap initiator
   * @returns
   */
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
   * Decrease the length of a position. The segment of the position to be decreased must be empty.
   *
   * @param position The address of the position to decrease.
   * @param side The side of the position to decrease.
   * @param length The amount of length to decrease.
   * @param owner The owner of the position.
   * @param allowParallelExecution If true, the instructions will be grouped to allow parallel execution. Otherwise, the instructions will be executed sequentially.
   * @returns One transaction per resize step, or an empty array when there is nothing to remove.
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
   * Expand the position bin range to the left or right (lower or upper).
   *
   * @param position The address of the position to increase the length of.
   * @param side The side of the position to increase the length of. Must be either
   *             ResizeSide.Lower or ResizeSide.Upper.
   * @param length The number of bins to increase the length of. Position length after increase must be <= 1400.
   * @param funder The signer to account rental.
   * @param owner The owner of the position.
   * @param allowParallelExecution Whether to allow parallel execution of the transaction.
   * @returns The instructions to execute this instruction.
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
   * Simulates a rebalance operation on a position without actually executing it. It's recommended to use simulateRebalancePositionWithXStrategy instead unless you know what you're doing.
   *
   * @param positionAddress The address of the position to simulate rebalancing.
   * @param positionData The PositionData object associated with the position.
   * @param shouldClaimFee True if the fee should be claimed during rebalancing.
   * @param shouldClaimReward True if the reward should be claimed during rebalancing.
   * @param deposits An array of RebalanceWithDeposit objects representing the deposits to simulate.
   * @param withdraws An array of RebalanceWithWithdraw objects representing the withdraws to simulate.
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
   * Rebalances a position and claim rewards if specified.
   *
   * @param rebalancePositionResponse The result of `simulateRebalancePosition`.
   * @param maxActiveBinSlippage The maximum slippage allowed for active bin selection. The existing bin arrays within that many bins of the deposit and withdraw ranges are passed as well, which adds accounts to the transaction.
   * @param owner The owner of the position.
   * @param rentPayer The payer of every account the rebalance creates and of the position rent. Defaults to the owner.
   * @param slippage The slippage tolerance percentage for rebalncing.
   *
   * @returns An object containing the instructions to initialize new bin arrays and the instruction to rebalance the position.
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

  /**
   * Create an extended empty position.
   *
   * @param lowerBinid The lowest bin of the position.
   * @param upperBinId The highest bin of the position.
   * @param position The signer of the position.
   * @param owner The owner of the position.
   * @returns The instructions to create the extended empty position.
   */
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
   * Enables permissionless fee claiming for a position.
   * Anyone can then claim its fees to the owner, as often as they like and for part of the range. A Token 2022 mint with a transfer fee charges it on each claim, so when the fee has a maximum, many small claims cost the owner more than one.
   * @param
   *    - `position`: The address of the position account.
   *    - `owner`: The signer of the position owner.
   * @returns {Promise<{ instructions: Instruction[] }>} The instructions that set the position permission bit for fee claiming.
   */
  enablePositionPermissionlessClaimFee(
    params: EnablePositionPermissionlessClaimFeeParams,
  ) {
    return positionService.enablePositionPermissionlessClaimFee(this, params);
  }

  /**
   * Creates a limit-order instruction set for this LB pair.
   * When `relativeBin` is provided, the `bin.id` in `params.bins` will be treated as relative to the current active bin, which mean bin.id = bin.id + activeId. Otherwise, it will be absolute bin id.
   * The existing bin arrays within `maxActiveBinSlippage` bins of the order's bins are passed as well, which adds accounts to the transaction.
   *
   *
   * @param params Input parameters for placing a limit order.
   * @param params.owner Owner of the limit order.
   * @param params.payer Account paying rent for any newly created accounts.
   * @param params.sender Signer that owns the token account the order is funded from.
   * @param params.limitOrder Signer of the limit-order account.
   * @param params.params Limit-order configuration. `padding` is injected by the SDK.
   * @returns The instructions that place the limit order.
   */
  placeLimitOrder(
    params: PlaceLimitOrderParams,
  ): Promise<{ instructions: Instruction[] }> {
    return limitOrderService.placeLimitOrder(this, params);
  }

  /**
   * Cancels a limit order
   * @param
   *    - `limitOrderPubkey`: The address of the limit-order account to cancel.
   *    - `owner`: The signer of the owner of the limit-order account.
   *    - `binIds`: Bin IDs to cancel from the limit order.
   * @returns {Promise<{ instructions: Instruction[] }>} The instructions that cancel the limit order, ensures owner ATAs for both pool
   *    mints (including idempotent creates for non-SOL legs), and unwraps SOL when applicable.
   */
  cancelLimitOrder(params: CancelLimitOrderParams) {
    return limitOrderService.cancelLimitOrder(this, params);
  }

  /**
   * Closes a limit-order account if it has no remaining open bins.
   * @param
   *    - `limitOrder`: The address of the limit-order account to close.
   *    - `owner`: The signer of the owner of the limit-order account.
   *    - `rentReceiver`: The account that receives reclaimed rent from the closed limit-order account.
   * @returns {Promise<{ instructions: Instruction[] }>} The instructions that close the limit-order account when it is empty.
   */
  closeLimitOrderIfEmpty(params: CloseLimitOrderIfEmptyParams) {
    return limitOrderService.closeLimitOrderIfEmpty(this, params);
  }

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
   * The slices and accounts of the transfer hooks for moving token X and token Y between the pool and the associated
   * token accounts of `owner`. An instruction that can move a token either way needs "both".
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
   * @deprecated Use `getTransferHookAccounts`. The accounts returned here do not fit a transfer hook whose accounts
   * depend on the transfer.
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

  /**
   * Fetches the oracle account and returns an IDynamicOracle instance that can be
   * used to query TWAP (Time-Weighted Average Price) data.
   *
   * @returns An IDynamicOracle instance with methods like getActiveIdByTime,
   * getPriceByTime, getUiPriceByTime, etc.
   */
  getOracle(): Promise<IDynamicOracle> {
    return oracleService.getOracle(this);
  }

  /**
   * Returns the instructions to increase the oracle observation storage length.
   * A longer oracle stores more historical data, enabling TWAP queries over
   * longer time ranges.
   *
   * @param lengthToAdd - Number of observation slots to add.
   * @param funder - The signer of the account funding the reallocation.
   * @returns The instructions that can be signed and sent.
   */
  increaseOracleLength(
    lengthToAdd: bigint,
    funder: TransactionSigner,
  ): Promise<{ instructions: Instruction[] }> {
    return oracleService.increaseOracleLength(this, lengthToAdd, funder);
  }
}
