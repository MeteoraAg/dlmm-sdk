import {
  type Account,
  AccountMeta,
  AccountRole,
  address,
  Address,
  assertAccountExists,
  assertAccountsExist,
  type Base58EncodedBytes,
  containsBytes,
  type Decoder,
  type EncodedAccount,
  fetchEncodedAccount,
  fetchEncodedAccounts,
  getAddressDecoder,
  getBase58Decoder,
  getBase64Encoder,
  type GetProgramAccountsMemcmpFilter,
  Instruction,
  isOption,
  type MaybeEncodedAccount,
  none,
  some,
  TransactionSigner,
  unwrapOption,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  decodeMint,
  decodeToken,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
  type Mint,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import Decimal from "decimal.js";
import {
  ALT_ADDRESS,
  BASIS_POINT_MAX,
  BIN_ARRAY_BITMAP_FEE,
  BIN_ARRAY_BITMAP_FEE_BN,
  BIN_ARRAY_DEFAULT_VERSION,
  BIN_ARRAY_FEE,
  BIN_ARRAY_FEE_BN,
  CollectFeeMode,
  ConcreteFunctionType,
  DEFAULT_ADDRESS,
  DEFAULT_BIN_PER_POSITION,
  FEE_PRECISION,
  LAMPORTS_PER_SOL,
  MAX_ACTIVE_BIN_SLIPPAGE,
  MAX_BIN_ARRAY_SIZE,
  MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX,
  MAX_BIN_PER_LIMIT_ORDER,
  MAX_BINS_PER_POSITION,
  MAX_CLAIM_ALL_ALLOWED,
  MAX_EXTRA_BIN_ARRAYS,
  MAX_FEE_RATE,
  MAX_RESIZE_LENGTH,
  MINIMUM_LIQUIDITY,
  NATIVE_MINT,
  POSITION_FEE,
  POSITION_FEE_BN,
  POSITION_MAX_LENGTH,
  PRECISION,
  SCALE_OFFSET,
  TOKEN_ACCOUNT_FEE_BN,
  U64_MAX,
} from "./constants";
import {
  BIN_ARRAY_DISCRIMINATOR,
  decodeBinArray,
  decodeBinArrayBitmapExtension,
  decodeLbPair,
  decodePositionV2,
  decodePresetParameter2,
  fetchLbPair,
  fetchMaybeLbPair,
  getAddLiquidity2Instruction,
  getAddLiquidityByStrategy2Instruction,
  getAddLiquidityByWeight2Instruction,
  getAddLiquidityByWeightInstruction,
  getAddLiquidityOneSideInstruction,
  getAddLiquidityOneSidePrecise2Instruction,
  getBinArrayDecoder,
  getCancelLimitOrderInstruction,
  getClaimFee2Instruction,
  getClaimReward2Instruction,
  getCloseLimitOrderIfEmptyInstruction,
  getClosePosition2Instruction,
  getClosePositionIfEmptyInstruction,
  getDecreasePositionLengthInstruction,
  getGoToABinInstruction,
  getIncreaseOracleLengthInstruction,
  getIncreasePositionLength2Instruction,
  getIncreasePositionLengthInstruction,
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
  getInitializeCustomizablePermissionlessLbPair2Instruction,
  getInitializeCustomizablePermissionlessLbPairInstruction,
  getInitializeLbPair2Instruction,
  getInitializeLbPairInstruction,
  getInitializePosition2Instruction,
  getInitializePositionByOperatorInstruction,
  getInitializePositionInstruction,
  getLbPairDecoder,
  getPlaceLimitOrderInstruction,
  getPresetParameter2Decoder,
  getPresetParameterDecoder,
  getRebalanceLiquidityInstruction,
  getRemoveLiquidityByRange2Instruction,
  getSetActivationPointInstruction,
  getSetPairStatusInstruction,
  getSetPairStatusPermissionlessInstruction,
  getSetPermissionlessOperationBitsInstruction,
  getSwap2Instruction,
  getSwapExactOut2Instruction,
  getSwapWithPriceImpact2Instruction,
  LB_PAIR_DISCRIMINATOR,
  POSITION_V2_DISCRIMINATOR,
  PRESET_PARAMETER2_DISCRIMINATOR,
  type PlaceLimitOrderParamsArgs,
} from "./generated";
import {
  binIdToBinArrayIndex,
  capSlippagePercentage,
  chunkDepositWithRebalanceEndpoint,
  chunkedGetMultipleAccountInfos,
  chunkedGetProgramAccounts,
  fetchBinArrayExistence,
  chunks,
  computeFeeFromAmount,
  deriveBinArray,
  deriveBinArrayBitmapExtension,
  deriveCustomizablePermissionlessLbPair,
  deriveEventAuthority,
  derivePlaceHolderAccountMeta,
  deriveLbPair,
  deriveLbPair2,
  deriveLbPairWithPresetParamWithIndexKey,
  deriveOperator,
  deriveOracle,
  derivePosition,
  deriveReserve,
  deriveTokenBadge,
  encodePositionPermissions,
  enumerateBins,
  findNextBinArrayIndexWithLiquidity,
  findNextBinArrayWithLiquidity,
  getAccountDiscriminator,
  getAmountOut,
  getAndCapMaxActiveBinSlippage,
  getBinArrayInfoForNonContiguousBinIds,
  getBinArrayLowerUpperBinId,
  getBinCount,
  getBinFromBinArray,
  getBinMaxAmountOut,
  getFeeMode,
  getOrCreateATAInstruction,
  getPositionCountByBinCount,
  getPriceOfBinByBinId,
  getProgramAddress,
  getSlippageMaxAmount,
  getSlippageMinAmount,
  getTokenProgramId,
  getTotalFee,
  IDynamicOracle,
  isBinIdWithinBinArray,
  isOverflowDefaultBinArrayBitmap,
  isSupportLimitOrder,
  Opt,
  range,
  swapExactInQuoteAtBin,
  swapExactOutQuoteAtBin,
  toStrategyParameters,
  toWeightDistribution,
  unwrapSOLInstruction,
  wrapOracle,
  wrapSOLInstruction,
} from "./helpers";
import {
  binArrayLbPairFilter,
  limitOrderFilter,
  limitOrderLbPairFilter,
  limitOrderOwnerFilter,
  positionLbPairFilter,
  positionOwnerFilter,
  positionV2Filter,
  presetParameter2BaseFactorFilter,
  presetParameter2BaseFeePowerFactor,
  presetParameter2BinStepFilter,
} from "./helpers/accountFilters";
import {
  compressBinAmount,
  computeBaseFactorFromFeeBps,
  distributeAmountToCompressedBinsByRatio,
  findOptimumDecompressMultiplier,
  generateAmountForBinRange,
  getPositionCount,
  getQPriceFromId,
  mulShr,
  Rounding,
  wrappingSubU128,
} from "./helpers/math";
import {
  chunkBinIds,
  chunkBinRange,
  getBinArrayAccountMetasCoverage,
  getBinArrayIndexesCoverage,
  getExtendedPositionBinCount,
  getPositionExpandRentExemption,
  getPositionBinsWithLiquidity,
  IPosition,
  isPositionNoFee,
  isPositionNoReward,
  wrapPosition,
} from "./helpers/positions";
import {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
  getExtraAccountMetasForTransferHook,
  resolveTransferHook,
  TokenTransfer,
  getMultipleMintsExtraAccountMetasForTransferHook,
  TokenScale,
} from "./helpers/token_2022";
import {
  AccountName,
  ActionType,
  ActivationType,
  Bin,
  BinAndAmount,
  BinArray,
  BinArrayAccount,
  BinArrayBitmapExtension,
  BinArrayBitmapExtensionAccount,
  BinLiquidity,
  BinLiquidityDistribution,
  Clock,
  ClockLayout,
  CompressedBinDepositAmounts,
  DlmmRpc,
  EmissionRate,
  FeeInfo,
  GetPositionsOpt,
  InitCustomizablePermissionlessPairIx,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse,
  InitializeMultiplePositionAndAddLiquidityByStrategyResponse2,
  LbPair,
  LbPairAccount,
  LbPosition,
  LIMIT_ORDER_BIN_DATA_SIZE,
  LIMIT_ORDER_MIN_SIZE,
  LimitOrderInfo,
  LiquidityOneSideParameter,
  LiquidityParameter,
  LiquidityParameterByStrategy,
  LiquidityParameterByWeight,
  MEMO_PROGRAM_ID,
  PairLockInfo,
  PairStatus,
  PairType,
  ParsedLimitOrderWithPubkey,
  PositionBinData,
  PositionData,
  PositionInfo,
  PositionPermission,
  PositionVersion,
  ProgramAccount,
  ProgramStrategyParameter,
  REBALANCE_POSITION_PADDING,
  RebalanceAddLiquidityParam,
  RebalancePositionBinArrayRentalCostQuote,
  RebalancePositionResponse,
  RebalanceRemoveLiquidityParam,
  RemainingAccountsInfoSlice,
  ResizeSide,
  SeedLiquidityResponse,
  SeedLiquiditySingleBinResponse,
  ShrinkMode,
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
  TransferDirection,
  TQuoteCreatePositionParams,
  vParameters,
} from "./types";
import { ILimitOrder, wrapLimitOrder } from "./helpers/limitOrders";
import { DlmmSdkError } from "./errors";
import {
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
  getRebalanceBinArrayIndexesAndBitmapCoverage,
  RebalancePosition,
  RebalanceWithDeposit,
  RebalanceWithWithdraw,
  toAmountIntoBins,
} from "./helpers/rebalance";
import { RebalanceStrategyBuilder } from "./helpers/rebalance/strategy";
import { BalancedStrategyBuilder } from "./helpers/rebalance/strategy/balanced";

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);
const SYSVAR_RENT_ADDRESS = address(
  "SysvarRent111111111111111111111111111111111",
);

const base58Decoder = getBase58Decoder();
const base64Encoder = getBase64Encoder();

function existingAccount(account: MaybeEncodedAccount): EncodedAccount {
  assertAccountExists(account);
  return account;
}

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
    private opt?: Opt,
  ) {}

  private static async fetchProgramAccounts<T>(
    rpc: DlmmRpc,
    programAddress: Address,
    accountName: AccountName,
    decoder: Decoder<T>,
    filters: GetProgramAccountsMemcmpFilter[] = [],
  ): Promise<ProgramAccount<T>[]> {
    const accounts = await rpc
      .getProgramAccounts(programAddress, {
        encoding: "base64",
        filters: [
          {
            memcmp: {
              offset: 0n,
              bytes: base58Decoder.decode(
                getAccountDiscriminator(accountName),
              ) as Base58EncodedBytes,
              encoding: "base58",
            },
          },
          ...filters,
        ],
      })
      .send();

    return accounts.map(({ pubkey, account }) => ({
      publicKey: pubkey,
      account: decoder.decode(base64Encoder.encode(account.data[0])),
    }));
  }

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
  public static async getLbPairs(
    rpc: DlmmRpc,
    opt?: Opt,
  ): Promise<LbPairAccount[]> {
    const programAddress = getProgramAddress(opt);
    return DLMM.fetchProgramAccounts(
      rpc,
      programAddress,
      "lbPair",
      getLbPairDecoder(),
    );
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
  public static async getPairPubkeyIfExists(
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
    const programAddress = getProgramAddress(opt);
    const matchesRequest = (lbPair: LbPair) =>
      lbPair.parameters.baseFeePowerFactor === baseFeePowerFactor &&
      (concreteFunctionType !== ConcreteFunctionType.LimitOrder ||
        isSupportLimitOrder(lbPair)) &&
      (collectFeeMode === undefined ||
        lbPair.parameters.collectFeeMode === collectFeeMode);

    const [lbPair2Key] = await deriveLbPair2(
      tokenX,
      tokenY,
      binStep,
      baseFactor,
      programAddress,
    );
    const [lbPair2Account] = await chunkedGetMultipleAccountInfos(rpc, [
      lbPair2Key,
    ]);
    const account2 = decodeLbPair(lbPair2Account);
    if (account2.exists && matchesRequest(account2.data)) {
      return lbPair2Key;
    }

    const [lbPairKey] = await deriveLbPair(
      tokenX,
      tokenY,
      binStep,
      programAddress,
    );

    const [lbPairAccount] = await chunkedGetMultipleAccountInfos(rpc, [
      lbPairKey,
    ]);
    const account = decodeLbPair(lbPairAccount);
    if (
      account.exists &&
      account.data.parameters.baseFactor === baseFactor &&
      matchesRequest(account.data)
    ) {
      return lbPairKey;
    }

    let presetParametersWithIndex = await DLMM.fetchProgramAccounts(
      rpc,
      programAddress,
      "presetParameter2",
      getPresetParameter2Decoder(),
      [
        presetParameter2BinStepFilter(binStep),
        presetParameter2BaseFactorFilter(baseFactor),
        presetParameter2BaseFeePowerFactor(baseFeePowerFactor),
      ],
    );

    presetParametersWithIndex = presetParametersWithIndex.filter((p) => {
      return (
        p.account.concreteFunctionType ==
          (concreteFunctionType ?? ConcreteFunctionType.LimitOrder) &&
        p.account.collectFeeMode == (collectFeeMode ?? CollectFeeMode.InputOnly)
      );
    });

    if (presetParametersWithIndex.length > 0) {
      const possibleLbPairKeys = await Promise.all(
        presetParametersWithIndex.map(async (account) => {
          return (
            await deriveLbPairWithPresetParamWithIndexKey(
              account.publicKey,
              tokenX,
              tokenY,
              programAddress,
            )
          )[0];
        }),
      );

      const accounts = await chunkedGetMultipleAccountInfos(
        rpc,
        possibleLbPairKeys,
      );

      for (let i = 0; i < possibleLbPairKeys.length; i++) {
        const pairKey = possibleLbPairKeys[i];
        const account = accounts[i];

        if (account.exists) {
          return pairKey;
        }
      }
    }

    return null;
  }

  public static async getCustomizablePermissionlessLbPairIfExists(
    rpc: DlmmRpc,
    tokenX: Address,
    tokenY: Address,
    opt?: Opt,
  ): Promise<Address | null> {
    const programAddress = getProgramAddress(opt);

    try {
      const [lpPair] = await deriveCustomizablePermissionlessLbPair(
        tokenX,
        tokenY,
        programAddress,
      );
      const account = await fetchMaybeLbPair(rpc, lpPair);
      if (account.exists) return lpPair;

      return null;
    } catch (error) {
      return null;
    }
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
    const programAddress = getProgramAddress(opt);

    const binArrayBitMapExtensionPubkey = (
      await deriveBinArrayBitmapExtension(dlmm, programAddress)
    )[0];
    let accountsToFetch = [
      dlmm,
      binArrayBitMapExtensionPubkey,
      SYSVAR_CLOCK_ADDRESS,
    ];

    const accountsInfo = await chunkedGetMultipleAccountInfos(
      rpc,
      accountsToFetch,
    );

    const lbPairAccountInfo = accountsInfo[0];
    if (
      !lbPairAccountInfo.exists ||
      !containsBytes(lbPairAccountInfo.data, LB_PAIR_DISCRIMINATOR, 0)
    )
      throw new Error(`LB Pair account ${dlmm} not found`);

    const lbPairAccInfo = decodeLbPair(lbPairAccountInfo).data;

    const binArrayBitMapAccountInfo = accountsInfo[1];

    let binArrayBitMapExtensionAccInfo: BinArrayBitmapExtension | null = null;
    if (binArrayBitMapAccountInfo.exists) {
      binArrayBitMapExtensionAccInfo = decodeBinArrayBitmapExtension(
        binArrayBitMapAccountInfo,
      ).data;
    }

    const clockAccountInfo = accountsInfo[2];
    if (!clockAccountInfo.exists) throw new Error(`Clock account not found`);
    const clock = ClockLayout.decode(clockAccountInfo.data) as Clock;

    accountsToFetch = [
      lbPairAccInfo.reserveX,
      lbPairAccInfo.reserveY,
      lbPairAccInfo.tokenXMint,
      lbPairAccInfo.tokenYMint,
      lbPairAccInfo.rewardInfos[0].vault,
      lbPairAccInfo.rewardInfos[1].vault,
      lbPairAccInfo.rewardInfos[0].mint,
      lbPairAccInfo.rewardInfos[1].mint,
    ];

    const [
      reserveXAccount,
      reserveYAccount,
      tokenXMintAccount,
      tokenYMintAccount,
      reward0VaultAccount,
      reward1VaultAccount,
      reward0MintAccount,
      reward1MintAccount,
    ] = (await chunkedGetMultipleAccountInfos(rpc, accountsToFetch)).map(
      existingAccount,
    );

    let binArrayBitmapExtension: BinArrayBitmapExtensionAccount | null;
    if (binArrayBitMapExtensionAccInfo) {
      binArrayBitmapExtension = {
        account: binArrayBitMapExtensionAccInfo,
        publicKey: binArrayBitMapExtensionPubkey,
      };
    }

    const reserveXBalance = decodeToken(reserveXAccount).data;
    const reserveYBalance = decodeToken(reserveYAccount).data;

    const mintX = decodeMint(tokenXMintAccount);

    const mintY = decodeMint(tokenYMintAccount);

    const [
      tokenXTransferHook,
      tokenYTransferHook,
      reward0TransferHook,
      reward1TransferHook,
    ] = await Promise.all([
      getExtraAccountMetasForTransferHook(
        rpc,
        lbPairAccInfo.tokenXMint,
        tokenXMintAccount,
      ),
      getExtraAccountMetasForTransferHook(
        rpc,
        lbPairAccInfo.tokenYMint,
        tokenYMintAccount,
      ),
      reward0MintAccount
        ? getExtraAccountMetasForTransferHook(
            rpc,
            lbPairAccInfo.rewardInfos[0].mint,
            reward0MintAccount,
          )
        : [],
      reward1MintAccount
        ? getExtraAccountMetasForTransferHook(
            rpc,
            lbPairAccInfo.rewardInfos[1].mint,
            reward1MintAccount,
          )
        : [],
    ]);

    const tokenX: TokenReserve = {
      publicKey: lbPairAccInfo.tokenXMint,
      reserve: lbPairAccInfo.reserveX,
      amount: reserveXBalance.amount,
      mint: mintX,
      owner: tokenXMintAccount.programAddress,
      transferHookAccountMetas: tokenXTransferHook,
    };

    const tokenY: TokenReserve = {
      publicKey: lbPairAccInfo.tokenYMint,
      reserve: lbPairAccInfo.reserveY,
      amount: reserveYBalance.amount,
      mint: mintY,
      owner: tokenYMintAccount.programAddress,
      transferHookAccountMetas: tokenYTransferHook,
    };

    const reward0: TokenReserve =
      lbPairAccInfo.rewardInfos[0].mint !== DEFAULT_ADDRESS
        ? {
            publicKey: lbPairAccInfo.rewardInfos[0].mint,
            reserve: lbPairAccInfo.rewardInfos[0].vault,
            amount: decodeToken(reward0VaultAccount).data.amount,
            mint: decodeMint(reward0MintAccount),
            owner: reward0MintAccount.programAddress,
            transferHookAccountMetas: reward0TransferHook,
          }
        : null;

    const reward1: TokenReserve =
      lbPairAccInfo.rewardInfos[1].mint !== DEFAULT_ADDRESS
        ? {
            publicKey: lbPairAccInfo.rewardInfos[1].mint,
            reserve: lbPairAccInfo.rewardInfos[1].vault,
            amount: decodeToken(reward1VaultAccount).data.amount,
            mint: decodeMint(reward1MintAccount),
            owner: reward1MintAccount.programAddress,
            transferHookAccountMetas: reward1TransferHook,
          }
        : null;

    return new DLMM(
      dlmm,
      rpc,
      programAddress,
      lbPairAccInfo,
      binArrayBitmapExtension,
      tokenX,
      tokenY,
      [reward0, reward1],
      clock,
      opt,
    );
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

    const binArrayBitMapExtensions = await Promise.all(
      dlmmList.map(
        async (lbPair) =>
          (await deriveBinArrayBitmapExtension(lbPair, programAddress))[0],
      ),
    );
    const accountsToFetch = [
      ...dlmmList,
      ...binArrayBitMapExtensions,
      SYSVAR_CLOCK_ADDRESS,
    ];

    let accountsInfo = await chunkedGetMultipleAccountInfos(
      rpc,
      accountsToFetch,
    );

    const clockAccount = accountsInfo.pop();
    if (!clockAccount.exists) throw new Error(`Clock account not found`);
    const clock = ClockLayout.decode(clockAccount.data) as Clock;

    const lbPairArraysMap = new Map<string, LbPair>();
    for (let i = 0; i < dlmmList.length; i++) {
      const lbPairPubKey = dlmmList[i];
      const lbPairAccountInfo = accountsInfo[i];
      if (
        !lbPairAccountInfo.exists ||
        !containsBytes(lbPairAccountInfo.data, LB_PAIR_DISCRIMINATOR, 0)
      )
        throw new Error(`LB Pair account ${lbPairPubKey} not found`);
      const lbPairAccInfo = decodeLbPair(lbPairAccountInfo).data;
      lbPairArraysMap.set(lbPairPubKey, lbPairAccInfo);
    }

    const binArrayBitMapExtensionsMap = new Map<
      string,
      BinArrayBitmapExtension
    >();
    for (let i = dlmmList.length; i < accountsInfo.length; i++) {
      const index = i - dlmmList.length;
      const lbPairPubkey = dlmmList[index];
      const binArrayBitMapAccountInfo = accountsInfo[i];
      if (binArrayBitMapAccountInfo.exists) {
        const binArrayBitMapExtensionAccInfo = decodeBinArrayBitmapExtension(
          binArrayBitMapAccountInfo,
        ).data;
        binArrayBitMapExtensionsMap.set(
          lbPairPubkey,
          binArrayBitMapExtensionAccInfo,
        );
      }
    }

    // One entry per item of dlmmList, which can list a pair more than once
    const lbPairs = dlmmList.map((lbPair) => lbPairArraysMap.get(lbPair));

    const reservePublicKeys = lbPairs
      .map(({ reserveX, reserveY }) => [reserveX, reserveY])
      .flat();

    const tokenMintPublicKeys = lbPairs
      .map(({ tokenXMint, tokenYMint }) => [tokenXMint, tokenYMint])
      .flat();

    const rewardVaultPublicKeys = lbPairs
      .map(({ rewardInfos }) => rewardInfos.map(({ vault }) => vault))
      .flat();

    const rewardMintPublicKeys = lbPairs
      .map(({ rewardInfos }) => rewardInfos.map(({ mint }) => mint))
      .flat();

    accountsInfo = await chunkedGetMultipleAccountInfos(rpc, [
      ...reservePublicKeys,
      ...tokenMintPublicKeys,
      ...rewardVaultPublicKeys,
      ...rewardMintPublicKeys,
    ]);

    const offsetToTokenMint = reservePublicKeys.length;
    const offsetToRewardMint =
      reservePublicKeys.length +
      tokenMintPublicKeys.length +
      rewardVaultPublicKeys.length;

    const tokenMintAccounts = accountsInfo.slice(
      offsetToTokenMint,
      offsetToTokenMint + tokenMintPublicKeys.length,
    );

    const rewardMintAccounts = accountsInfo.slice(
      offsetToRewardMint,
      offsetToRewardMint + rewardMintPublicKeys.length,
    );

    const tokenMintsWithAccount = tokenMintPublicKeys
      .map((key, idx) => {
        return {
          mintAddress: key,
          mintAccountInfo: existingAccount(tokenMintAccounts[idx]),
        };
      })
      .filter(({ mintAddress }) => mintAddress !== DEFAULT_ADDRESS);

    const rewardMintsWithAccount = rewardMintPublicKeys
      .map((key, idx) => {
        return {
          mintAddress: key,
          mintAccountInfo: existingAccount(rewardMintAccounts[idx]),
        };
      })
      .filter(({ mintAddress }) => mintAddress !== DEFAULT_ADDRESS);

    const uniqueMintWithAccounts = Array.from(
      new Set(tokenMintsWithAccount.concat(rewardMintsWithAccount)),
    );

    const mintHookAccountsMap =
      await getMultipleMintsExtraAccountMetasForTransferHook(
        rpc,
        uniqueMintWithAccounts,
      );

    const lbClmmImpl = dlmmList.map((lbPair, index) => {
      const lbPairState = lbPairArraysMap.get(lbPair);
      if (!lbPairState) throw new Error(`LB Pair ${lbPair} state not found`);

      const binArrayBitmapExtensionState =
        binArrayBitMapExtensionsMap.get(lbPair);
      const binArrayBitmapExtensionPubkey = binArrayBitMapExtensions[index];

      let binArrayBitmapExtension: BinArrayBitmapExtensionAccount | null = null;
      if (binArrayBitmapExtensionState) {
        binArrayBitmapExtension = {
          account: binArrayBitmapExtensionState,
          publicKey: binArrayBitmapExtensionPubkey,
        };
      }

      const reserveXAccountInfo = accountsInfo[index * 2];
      const reserveYAccountInfo = accountsInfo[index * 2 + 1];

      let offsetToTokenMint = reservePublicKeys.length;

      const tokenXMintAccountInfo = existingAccount(
        accountsInfo[offsetToTokenMint + index * 2],
      );
      const tokenYMintAccountInfo = existingAccount(
        accountsInfo[offsetToTokenMint + index * 2 + 1],
      );

      const offsetToRewardVaultAccountInfos =
        offsetToTokenMint + tokenMintPublicKeys.length;

      const reward0VaultAccountInfo = existingAccount(
        accountsInfo[offsetToRewardVaultAccountInfos + index * 2],
      );
      const reward1VaultAccountInfo = existingAccount(
        accountsInfo[offsetToRewardVaultAccountInfos + index * 2 + 1],
      );

      const offsetToRewardMintAccountInfos =
        offsetToRewardVaultAccountInfos + rewardVaultPublicKeys.length;

      const reward0MintAccountInfo = existingAccount(
        accountsInfo[offsetToRewardMintAccountInfos + index * 2],
      );
      const reward1MintAccountInfo = existingAccount(
        accountsInfo[offsetToRewardMintAccountInfos + index * 2 + 1],
      );

      if (!reserveXAccountInfo.exists || !reserveYAccountInfo.exists)
        throw new Error(`Reserve account for LB Pair ${lbPair} not found`);

      const reserveXBalance = decodeToken(reserveXAccountInfo).data;
      const reserveYBalance = decodeToken(reserveYAccountInfo).data;

      const mintX = decodeMint(tokenXMintAccountInfo);

      const mintY = decodeMint(tokenYMintAccountInfo);

      const tokenX: TokenReserve = {
        publicKey: lbPairState.tokenXMint,
        reserve: lbPairState.reserveX,
        mint: mintX,
        amount: reserveXBalance.amount,
        owner: tokenXMintAccountInfo.programAddress,
        transferHookAccountMetas:
          mintHookAccountsMap.get(lbPairState.tokenXMint) ?? [],
      };

      const tokenY: TokenReserve = {
        publicKey: lbPairState.tokenYMint,
        reserve: lbPairState.reserveY,
        amount: reserveYBalance.amount,
        mint: mintY,
        owner: tokenYMintAccountInfo.programAddress,
        transferHookAccountMetas:
          mintHookAccountsMap.get(lbPairState.tokenYMint) ?? [],
      };

      const reward0: TokenReserve =
        lbPairState.rewardInfos[0].mint !== DEFAULT_ADDRESS
          ? {
              publicKey: lbPairState.rewardInfos[0].mint,
              reserve: lbPairState.rewardInfos[0].vault,
              amount: decodeToken(reward0VaultAccountInfo).data.amount,
              mint: decodeMint(reward0MintAccountInfo),
              owner: reward0MintAccountInfo.programAddress,
              transferHookAccountMetas:
                mintHookAccountsMap.get(lbPairState.rewardInfos[0].mint) ?? [],
            }
          : null;

      const reward1: TokenReserve =
        lbPairState.rewardInfos[1].mint !== DEFAULT_ADDRESS
          ? {
              publicKey: lbPairState.rewardInfos[1].mint,
              reserve: lbPairState.rewardInfos[1].vault,
              amount: decodeToken(reward1VaultAccountInfo).data.amount,
              mint: decodeMint(reward1MintAccountInfo),
              owner: reward1MintAccountInfo.programAddress,
              transferHookAccountMetas:
                mintHookAccountsMap.get(lbPairState.rewardInfos[1].mint) ?? [],
            }
          : null;

      return new DLMM(
        lbPair,
        rpc,
        programAddress,
        lbPairState,
        binArrayBitmapExtension,
        tokenX,
        tokenY,
        [reward0, reward1],
        clock,
        opt,
      );
    });

    return lbClmmImpl;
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
  static async getAllPresetParameters(rpc: DlmmRpc, opt?: Opt) {
    const programAddress = getProgramAddress(opt);

    const [presetParameter, presetParameter2] = await Promise.all([
      DLMM.fetchProgramAccounts(
        rpc,
        programAddress,
        "presetParameter",
        getPresetParameterDecoder(),
      ),
      DLMM.fetchProgramAccounts(
        rpc,
        programAddress,
        "presetParameter2",
        getPresetParameter2Decoder(),
      ),
    ]);

    return {
      presetParameter,
      presetParameter2,
    };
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
  static async getAllLbPairPositionsByUser(
    rpc: DlmmRpc,
    userPubKey: Address,
    opt?: Opt,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<Map<string, PositionInfo>> {
    const programAddress = getProgramAddress(opt);

    const positionsV2 = await chunkedGetProgramAccounts(
      rpc,
      programAddress,
      [positionV2Filter(), positionOwnerFilter(userPubKey)],
      getPositionsOpt?.chunkSize,
      getPositionsOpt?.onChunkFetched,
      getPositionsOpt?.isParallelExecution,
    );

    const positionWrappers: IPosition[] = [
      ...positionsV2.map((p) => wrapPosition(p.pubkey, p.account)),
    ];

    const binArrayPubkeySetV2 = new Set<Address>();
    const lbPairSetV2 = new Set<Address>();

    await Promise.all(
      positionWrappers.map(async (p) => {
        const binArrayKeys = await p.getBinArrayKeysCoverage(programAddress);
        binArrayKeys.forEach((binArrayKey) => {
          binArrayPubkeySetV2.add(binArrayKey);
        });
        lbPairSetV2.add(p.lbPair());
      }),
    );

    const binArrayPubkeyArrayV2 = Array.from(binArrayPubkeySetV2);
    const lbPairKeys = Array.from(lbPairSetV2);

    const [clockAccInfo, ...binArraysAccInfo] =
      await chunkedGetMultipleAccountInfos(rpc, [
        SYSVAR_CLOCK_ADDRESS,
        ...binArrayPubkeyArrayV2,
        ...lbPairKeys,
      ]);

    const positionBinArraysMapV2 = new Map();

    for (let i = 0; i < binArrayPubkeyArrayV2.length; i++) {
      const binArrayPubkey = binArrayPubkeyArrayV2[i];
      const binArrayAccInfoBufferV2 = binArraysAccInfo[i];
      if (binArrayAccInfoBufferV2.exists) {
        const binArrayAccInfo = decodeBinArray(binArrayAccInfoBufferV2).data;
        positionBinArraysMapV2.set(binArrayPubkey, binArrayAccInfo);
      }
    }

    const lbPairMap = new Map<string, LbPair>();
    for (
      let i = binArrayPubkeyArrayV2.length;
      i < binArraysAccInfo.length;
      i++
    ) {
      const lbPairPubkey = lbPairKeys[i - binArrayPubkeyArrayV2.length];
      const lbPairAccInfoBufferV2 = binArraysAccInfo[i];
      if (!lbPairAccInfoBufferV2.exists)
        throw new Error(`LB Pair account ${lbPairPubkey} not found`);
      const lbPairAccInfo = decodeLbPair(lbPairAccInfoBufferV2).data;
      lbPairMap.set(lbPairPubkey, lbPairAccInfo);
    }

    const accountKeys = Array.from(lbPairMap.values())
      .map(({ reserveX, reserveY, tokenXMint, tokenYMint, rewardInfos }) => [
        reserveX,
        reserveY,
        tokenXMint,
        tokenYMint,
        rewardInfos[0].mint,
        rewardInfos[1].mint,
      ])
      .flat();

    const accountInfos = await chunkedGetMultipleAccountInfos(rpc, accountKeys);

    const lbPairReserveMap = new Map<
      string,
      { reserveX: bigint; reserveY: bigint }
    >();

    const lbPairMintMap = new Map<
      string,
      {
        mintX: Account<Mint>;
        mintY: Account<Mint>;
        rewardMint0: Account<Mint> | null;
        rewardMint1: Account<Mint> | null;
      }
    >();

    lbPairKeys.forEach((lbPair, idx) => {
      const index = idx * 6;
      const reserveXAccount = accountInfos[index];
      const reserveYAccount = accountInfos[index + 1];

      if (!reserveXAccount.exists || !reserveYAccount.exists)
        throw new Error(`Reserve account for LB Pair ${lbPair} not found`);

      const reserveAccX = decodeToken(reserveXAccount).data;
      const reserveAccY = decodeToken(reserveYAccount).data;

      lbPairReserveMap.set(lbPair, {
        reserveX: reserveAccX.amount,
        reserveY: reserveAccY.amount,
      });

      const mintXAccount = accountInfos[index + 2];
      const mintYAccount = accountInfos[index + 3];
      if (!mintXAccount.exists || !mintYAccount.exists)
        throw new Error(`Mint account for LB Pair ${lbPair} not found`);

      const mintX = decodeMint(mintXAccount);

      const mintY = decodeMint(mintYAccount);

      const rewardMint0Account = accountInfos[index + 4];
      const rewardMint1Account = accountInfos[index + 5];

      const lbPairState = lbPairMap.get(lbPair);

      let rewardMint0: Account<Mint> | null = null;
      let rewardMint1: Account<Mint> | null = null;

      if (lbPairState.rewardInfos[0].mint !== DEFAULT_ADDRESS) {
        rewardMint0 = decodeMint(existingAccount(rewardMint0Account));
      }

      if (lbPairState.rewardInfos[1].mint !== DEFAULT_ADDRESS) {
        rewardMint1 = decodeMint(existingAccount(rewardMint1Account));
      }

      lbPairMintMap.set(lbPair, {
        mintX,
        mintY,
        rewardMint0,
        rewardMint1,
      });
    });

    const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

    const positionsMap: Map<
      string,
      {
        publicKey: Address;
        lbPair: LbPair;
        tokenX: TokenReserve;
        tokenY: TokenReserve;
        lbPairPositionsData: Array<{
          publicKey: Address;
          positionData: PositionData;
          version: PositionVersion;
        }>;
      }
    > = new Map();

    for (const position of positionWrappers) {
      const lbPair = position.lbPair();
      const positionPubkey = position.address();
      const version = position.version();

      const lbPairAcc = lbPairMap.get(lbPair);
      const { mintX, mintY, rewardMint0, rewardMint1 } =
        lbPairMintMap.get(lbPair);

      const reserveXBalance =
        lbPairReserveMap.get(lbPair)?.reserveX ?? BigInt(0);
      const reserveYBalance =
        lbPairReserveMap.get(lbPair)?.reserveY ?? BigInt(0);

      const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairAcc);

      const tokenX: TokenReserve = {
        publicKey: lbPairAcc.tokenXMint,
        reserve: lbPairAcc.reserveX,
        amount: reserveXBalance,
        mint: mintX,
        owner: tokenXProgram,
        transferHookAccountMetas: [], // No need, the TokenReserve created just for processing position info, doesn't require any transaction
      };

      const tokenY: TokenReserve = {
        publicKey: lbPairAcc.tokenYMint,
        reserve: lbPairAcc.reserveY,
        amount: reserveYBalance,
        mint: mintY,
        owner: tokenYProgram,
        transferHookAccountMetas: [], // No need, the TokenReserve created just for processing position info, doesn't require any transaction
      };

      const positionData = await DLMM.processPosition(
        programAddress,
        lbPairAcc,
        clock,
        position,
        mintX,
        mintY,
        rewardMint0,
        rewardMint1,
        positionBinArraysMapV2,
      );

      if (positionData) {
        positionsMap.set(lbPair, {
          publicKey: lbPair,
          lbPair: lbPairAcc,
          tokenX,
          tokenY,
          lbPairPositionsData: [
            ...(positionsMap.get(lbPair)?.lbPairPositionsData ?? []),
            {
              publicKey: positionPubkey,
              positionData,
              version,
            },
          ],
        });
      }
    }

    return positionsMap;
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
  static async getPositionsByUserAndTokenAddress(
    rpc: DlmmRpc,
    userPubKey: Address,
    tokenMint: Address,
    opt?: Opt,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<Map<string, PositionInfo>> {
    const allPositions = await DLMM.getAllLbPairPositionsByUser(
      rpc,
      userPubKey,
      opt,
      getPositionsOpt,
    );

    const targetMint = tokenMint;
    const filteredPositions = new Map<string, PositionInfo>();

    for (const [lbPairKey, positionInfo] of allPositions) {
      const tokenXMint = positionInfo.lbPair.tokenXMint;
      const tokenYMint = positionInfo.lbPair.tokenYMint;

      if (tokenXMint === targetMint || tokenYMint === targetMint) {
        filteredPositions.set(lbPairKey, positionInfo);
      }
    }

    return filteredPositions;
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
  static async getLimitOrdersByUserAndTokenAddress(
    rpc: DlmmRpc,
    userPubKey: Address,
    tokenMint: Address,
    opt?: Opt,
  ): Promise<Map<string, LimitOrderInfo>> {
    const programAddress = getProgramAddress(opt);

    const limitOrderAccounts = await chunkedGetProgramAccounts(
      rpc,
      programAddress,
      [limitOrderFilter(), limitOrderOwnerFilter(userPubKey)],
    );

    const limitOrderWrappers: ILimitOrder[] = limitOrderAccounts.map(
      ({ pubkey, account }) => wrapLimitOrder(pubkey, account),
    );

    if (limitOrderWrappers.length === 0) {
      return new Map();
    }

    const lbPairKeys = Array.from(
      new Set(limitOrderWrappers.map((lo) => lo.lbPair())),
    );

    const lbPairAccInfos = await chunkedGetMultipleAccountInfos(
      rpc,
      lbPairKeys,
    );

    const lbPairMap = new Map<string, LbPair>();
    lbPairKeys.forEach((lbPairPubkey, i) => {
      const accInfo = lbPairAccInfos[i];
      if (!accInfo.exists) {
        throw new Error(`LB Pair account ${lbPairPubkey} not found`);
      }
      lbPairMap.set(lbPairPubkey, decodeLbPair(accInfo).data);
    });

    const targetMint = tokenMint;
    const matchingLbPairKeys = lbPairKeys.filter((lbPairPubkey) => {
      const lbPairState = lbPairMap.get(lbPairPubkey);
      return (
        lbPairState.tokenXMint === targetMint ||
        lbPairState.tokenYMint === targetMint
      );
    });

    if (matchingLbPairKeys.length === 0) {
      return new Map();
    }

    const matchingLbPairSet = new Set(matchingLbPairKeys);

    const matchingLimitOrders = limitOrderWrappers.filter((lo) =>
      matchingLbPairSet.has(lo.lbPair()),
    );

    const reserveAndMintKeys = matchingLbPairKeys
      .map((lbPairPubkey) => {
        const { reserveX, reserveY, tokenXMint, tokenYMint } =
          lbPairMap.get(lbPairPubkey);
        return [reserveX, reserveY, tokenXMint, tokenYMint];
      })
      .flat();

    const binArrayPubkeySet = new Set<Address>();
    await Promise.all(
      matchingLimitOrders.map(async (lo) => {
        (await lo.getBinArrayKeysCoverage(programAddress)).forEach((key) => {
          binArrayPubkeySet.add(key);
        });
      }),
    );
    const binArrayKeys = Array.from(binArrayPubkeySet);

    const [clockAccInfo, ...rest] = await chunkedGetMultipleAccountInfos(rpc, [
      SYSVAR_CLOCK_ADDRESS,
      ...binArrayKeys,
      ...reserveAndMintKeys,
    ]);

    const binArraysAccInfo = rest.slice(0, binArrayKeys.length);
    const reserveAndMintAccInfo = rest.slice(binArrayKeys.length);

    const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

    const binArrayMap = new Map<string, BinArray>();
    binArrayKeys.forEach((binArrayPubkey, i) => {
      const accInfo = binArraysAccInfo[i];
      if (accInfo.exists) {
        binArrayMap.set(binArrayPubkey, decodeBinArray(accInfo).data);
      }
    });

    const seenMints = new Set<string>();
    const mintsWithAccount = matchingLbPairKeys
      .flatMap((lbPairPubkey, idx) => {
        const { tokenXMint, tokenYMint } = lbPairMap.get(lbPairPubkey);
        const index = idx * 4;
        return [
          {
            mintAddress: tokenXMint,
            mintAccountInfo: reserveAndMintAccInfo[index + 2],
          },
          {
            mintAddress: tokenYMint,
            mintAccountInfo: reserveAndMintAccInfo[index + 3],
          },
        ];
      })
      .filter(
        (
          mint,
        ): mint is {
          mintAddress: Address;
          mintAccountInfo: Extract<MaybeEncodedAccount, { exists: true }>;
        } => {
          if (!mint.mintAccountInfo.exists || seenMints.has(mint.mintAddress)) {
            return false;
          }
          seenMints.add(mint.mintAddress);
          return true;
        },
      );

    const mintHookAccountsMap =
      await getMultipleMintsExtraAccountMetasForTransferHook(
        rpc,
        mintsWithAccount,
      );

    const lbPairTokenMap = new Map<
      string,
      {
        tokenX: TokenReserve;
        tokenY: TokenReserve;
        mintX: Account<Mint>;
        mintY: Account<Mint>;
      }
    >();

    matchingLbPairKeys.forEach((lbPairPubkey, idx) => {
      const index = idx * 4;
      const reserveXAccount = reserveAndMintAccInfo[index];
      const reserveYAccount = reserveAndMintAccInfo[index + 1];
      const mintXAccount = reserveAndMintAccInfo[index + 2];
      const mintYAccount = reserveAndMintAccInfo[index + 3];

      if (!reserveXAccount.exists || !reserveYAccount.exists) {
        throw new Error(
          `Reserve account for LB Pair ${lbPairPubkey} not found`,
        );
      }
      if (!mintXAccount.exists || !mintYAccount.exists) {
        throw new Error(`Mint account for LB Pair ${lbPairPubkey} not found`);
      }

      const lbPairState = lbPairMap.get(lbPairPubkey);
      const reserveAccX = decodeToken(reserveXAccount).data;
      const reserveAccY = decodeToken(reserveYAccount).data;

      const mintX = decodeMint(mintXAccount);
      const mintY = decodeMint(mintYAccount);

      const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairState);

      const tokenX: TokenReserve = {
        publicKey: lbPairState.tokenXMint,
        reserve: lbPairState.reserveX,
        amount: reserveAccX.amount,
        mint: mintX,
        owner: tokenXProgram,
        transferHookAccountMetas:
          mintHookAccountsMap.get(lbPairState.tokenXMint) ?? [],
      };

      const tokenY: TokenReserve = {
        publicKey: lbPairState.tokenYMint,
        reserve: lbPairState.reserveY,
        amount: reserveAccY.amount,
        mint: mintY,
        owner: tokenYProgram,
        transferHookAccountMetas:
          mintHookAccountsMap.get(lbPairState.tokenYMint) ?? [],
      };

      lbPairTokenMap.set(lbPairPubkey, {
        tokenX,
        tokenY,
        mintX,
        mintY,
      });
    });

    const limitOrdersMap = new Map<string, LimitOrderInfo>();

    for (const lo of matchingLimitOrders) {
      const lbPairKey = lo.lbPair();
      const lbPairState = lbPairMap.get(lbPairKey);
      const { tokenX, tokenY, mintX, mintY } = lbPairTokenMap.get(lbPairKey);

      const parsedLo = await lo.parseInfo(
        programAddress,
        lbPairState,
        mintX,
        mintY,
        clock,
        binArrayMap,
      );

      const entry: ParsedLimitOrderWithPubkey = {
        publicKey: lo.address(),
        limitOrderData: parsedLo,
      };

      const existing = limitOrdersMap.get(lbPairKey);
      if (existing) {
        existing.limitOrders.push(entry);
      } else {
        limitOrdersMap.set(lbPairKey, {
          publicKey: lo.lbPair(),
          lbPair: lbPairState,
          tokenX,
          tokenY,
          limitOrders: [entry],
        });
      }
    }

    return limitOrdersMap;
  }

  public static getPricePerLamport(
    tokenXDecimal: number,
    tokenYDecimal: number,
    price: number,
  ): string {
    return new Decimal(price)
      .mul(new Decimal(10 ** (tokenYDecimal - tokenXDecimal)))
      .toString();
  }

  public static getBinIdFromPrice(
    price: string | number | Decimal,
    binStep: number,
    min: boolean,
  ): number {
    const binStepNum = new Decimal(binStep).div(new Decimal(BASIS_POINT_MAX));
    const binId = new Decimal(price)
      .log()
      .dividedBy(new Decimal(1).add(binStepNum).log());
    const nearest = binId.toDecimalPlaces(0);
    if (binId.minus(nearest).abs().lt(1e-9)) return nearest.toNumber();
    return (min ? binId.floor() : binId.ceil()).toNumber();
  }

  /**
   * The function `getLbPairLockInfo` retrieves all pair positions that has locked liquidity.
   * @param {number} [lockDurationOpt] - An optional value indicating the minimum position lock duration that the function should return.
   * Depending on the lbPair activationType, the param should be a number of seconds or a number of slots.
   * @param {GetPositionsOpt} [getPositionsOpt] - Optional settings for chunked position fetching
   * @returns The function `getLbPairLockInfo` returns a `Promise` that resolves to a `PairLockInfo`
   * object. The `PairLockInfo` object contains an array of `PositionLockInfo` objects.
   */
  public async getLbPairLockInfo(
    lockDurationOpt?: number,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<PairLockInfo> {
    const lockDuration = lockDurationOpt | 0;

    const positionAccounts = await chunkedGetProgramAccounts(
      this.rpc,
      this.programAddress,
      [positionV2Filter(), positionLbPairFilter(this.pubkey)],
      getPositionsOpt?.chunkSize,
      getPositionsOpt?.onChunkFetched,
      getPositionsOpt?.isParallelExecution,
    );

    const lbPairPositions = positionAccounts.map((acc) => {
      return wrapPosition(acc.pubkey, acc.account);
    });

    // filter positions has lock_release_point > currentTimestamp + lockDurationSecs
    const clockAccInfo = await fetchEncodedAccount(
      this.rpc,
      SYSVAR_CLOCK_ADDRESS,
    );
    const clock = ClockLayout.decode(
      existingAccount(clockAccInfo).data,
    ) as Clock;

    const currentPoint =
      this.lbPair.activationType == ActivationType.Slot
        ? clock.slot
        : clock.unixTimestamp;

    const minLockReleasePoint = currentPoint + BigInt(lockDuration);

    const positionsWithLock = lbPairPositions.filter(
      (p) => p.lockReleasePoint() > minLockReleasePoint,
    );

    if (positionsWithLock.length == 0) {
      return {
        positions: [],
      };
    }

    const binArrayPubkeySetV2 = new Set<Address>();
    await Promise.all(
      positionsWithLock.map(async (position) => {
        const binArrayKeys = await position.getBinArrayKeysCoverage(
          this.programAddress,
        );

        binArrayKeys.forEach((key) => {
          binArrayPubkeySetV2.add(key);
        });
      }),
    );

    const binArrayPubkeyArrayV2 = Array.from(binArrayPubkeySetV2);

    const binArraysAccInfo = await chunkedGetMultipleAccountInfos(
      this.rpc,
      binArrayPubkeyArrayV2,
    );

    const positionBinArraysMapV2 = new Map();

    for (let i = 0; i < binArraysAccInfo.length; i++) {
      const binArrayPubkey = binArrayPubkeyArrayV2[i];
      const binArrayAccBufferV2 = binArraysAccInfo[i];
      if (binArrayAccBufferV2.exists) {
        const binArrayAccInfo = decodeBinArray(binArrayAccBufferV2).data;
        positionBinArraysMapV2.set(binArrayPubkey, binArrayAccInfo);
      }
    }

    const positionsLockInfo = await Promise.all(
      positionsWithLock.map(async (position) => {
        const positionData = await DLMM.processPosition(
          this.programAddress,
          this.lbPair,
          clock,
          position,
          this.tokenX.mint,
          this.tokenY.mint,
          this.rewards[0]?.mint,
          this.rewards[1]?.mint,
          positionBinArraysMapV2,
        );

        return {
          positionAddress: position.address(),
          owner: position.owner(),
          lockReleasePoint: Number(position.lockReleasePoint()),
          tokenXAmount: positionData?.totalXAmount ?? "0",
          tokenYAmount: positionData?.totalYAmount ?? "0",
        };
      }),
    );

    return {
      positions: positionsLockInfo,
    };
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
  public static async createCustomizablePermissionlessLbPair2(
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
    const programAddress = getProgramAddress(opt);

    const [tokenBadgeX] = await deriveTokenBadge(tokenX, programAddress);
    const [tokenBadgeY] = await deriveTokenBadge(tokenY, programAddress);

    const [
      tokenXAccount,
      tokenYAccount,
      tokenBadgeXAccount,
      tokenBadgeYAccount,
    ] = await chunkedGetMultipleAccountInfos(rpc, [
      tokenX,
      tokenY,
      tokenBadgeX,
      tokenBadgeY,
    ]);
    assertAccountExists(tokenXAccount);
    assertAccountExists(tokenYAccount);

    const [lbPair] = await deriveCustomizablePermissionlessLbPair(
      tokenX,
      tokenY,
      programAddress,
    );

    const [reserveX] = await deriveReserve(tokenX, lbPair, programAddress);
    const [reserveY] = await deriveReserve(tokenY, lbPair, programAddress);
    const [oracle] = await deriveOracle(lbPair, programAddress);
    const [eventAuthority] = await deriveEventAuthority(programAddress);

    const activeBinArrayIndex = binIdToBinArrayIndex(activeId);
    const binArrayBitmapExtension = isOverflowDefaultBinArrayBitmap(
      activeBinArrayIndex,
    )
      ? (await deriveBinArrayBitmapExtension(lbPair, programAddress))[0]
      : undefined;

    const [baseFactor, baseFeePowerFactor] = computeBaseFactorFromFeeBps(
      binStep,
      feeBps,
    );

    const ixData: InitCustomizablePermissionlessPairIx = {
      activeId,
      binStep,
      baseFactor,
      concreteFunctionType: concreteFunctionType
        ? concreteFunctionType
        : ConcreteFunctionType.LimitOrder,
      collectFeeMode: collectFeeMode
        ? collectFeeMode
        : CollectFeeMode.InputOnly,
      activationType,
      activationPoint: activationPoint != null ? some(activationPoint) : none(),
      hasAlphaVault,
      creatorPoolOnOffControl: creatorPoolOnOffControl
        ? creatorPoolOnOffControl
        : false,
      baseFeePowerFactor,
      padding: new Uint8Array(60),
    };

    const preInstructions: Instruction[] = [];

    const [userTokenX] = await findAssociatedTokenPda({
      mint: tokenX,
      owner: creatorKey.address,
      tokenProgram: tokenXAccount.programAddress,
    });

    const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: creatorKey,
      ata: userTokenX,
      owner: creatorKey.address,
      mint: tokenX,
      tokenProgram: tokenXAccount.programAddress,
    });

    preInstructions.push(createUserTokenXIx);

    const [userTokenY] = await findAssociatedTokenPda({
      mint: tokenY,
      owner: creatorKey.address,
      tokenProgram: tokenYAccount.programAddress,
    });

    const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: creatorKey,
      ata: userTokenY,
      owner: creatorKey.address,
      mint: tokenY,
      tokenProgram: tokenYAccount.programAddress,
    });

    preInstructions.push(createUserTokenYIx);

    const postInstructions: Instruction[] = [];

    // if either mint (tokenX or tokenY) is SOL, wrap a small amount to initialize the wrapped SOL account(s) then unwrap after the pool creation
    if (
      (tokenX === NATIVE_MINT || tokenY === NATIVE_MINT) &&
      !opt?.skipSolWrappingOperation
    ) {
      const wrapAmount = BigInt(1); // 1 lamport

      if (tokenX === NATIVE_MINT) {
        const wrapSOLIxX = wrapSOLInstruction(
          creatorKey,
          userTokenX,
          wrapAmount,
        );
        preInstructions.push(...wrapSOLIxX);
      }
      if (tokenY === NATIVE_MINT) {
        const wrapSOLIxY = wrapSOLInstruction(
          creatorKey,
          userTokenY,
          wrapAmount,
        );
        preInstructions.push(...wrapSOLIxY);
      }

      const unwrapSOLIx = await unwrapSOLInstruction(creatorKey);
      if (unwrapSOLIx) {
        postInstructions.push(unwrapSOLIx);
      }
    }

    const ix = getInitializeCustomizablePermissionlessLbPair2Instruction(
      {
        tokenBadgeX: tokenBadgeXAccount.exists ? tokenBadgeX : null,
        tokenBadgeY: tokenBadgeYAccount.exists ? tokenBadgeY : null,
        lbPair,
        reserveX,
        reserveY,
        binArrayBitmapExtension,
        tokenMintX: tokenX,
        tokenMintY: tokenY,
        oracle,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        userTokenX,
        userTokenY,
        funder: creatorKey,
        tokenProgramX: tokenXAccount.programAddress,
        tokenProgramY: tokenYAccount.programAddress,
        eventAuthority,
        program: programAddress,
        params: ixData,
      },
      { programAddress },
    );

    return { instructions: [...preInstructions, ix, ...postInstructions] };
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
  public static async createCustomizablePermissionlessLbPair(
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
    const programAddress = getProgramAddress(opt);

    const [lbPair] = await deriveCustomizablePermissionlessLbPair(
      tokenX,
      tokenY,
      programAddress,
    );

    const [tokenXAccount, tokenYAccount] = await fetchEncodedAccounts(rpc, [
      tokenX,
      tokenY,
    ]);
    assertAccountExists(tokenXAccount);
    assertAccountExists(tokenYAccount);

    const [reserveX] = await deriveReserve(tokenX, lbPair, programAddress);
    const [reserveY] = await deriveReserve(tokenY, lbPair, programAddress);
    const [oracle] = await deriveOracle(lbPair, programAddress);
    const [eventAuthority] = await deriveEventAuthority(programAddress);

    const activeBinArrayIndex = binIdToBinArrayIndex(activeId);
    const binArrayBitmapExtension = isOverflowDefaultBinArrayBitmap(
      activeBinArrayIndex,
    )
      ? (await deriveBinArrayBitmapExtension(lbPair, programAddress))[0]
      : undefined;

    const [baseFactor, baseFeePowerFactor] = computeBaseFactorFromFeeBps(
      binStep,
      feeBps,
    );

    if (baseFeePowerFactor !== 0) {
      throw "base factor for the give fee bps overflow u16";
    }

    const ixData: InitCustomizablePermissionlessPairIx = {
      activeId,
      binStep,
      baseFactor,
      concreteFunctionType: concreteFunctionType
        ? concreteFunctionType
        : ConcreteFunctionType.LimitOrder,
      collectFeeMode: collectFeeMode
        ? collectFeeMode
        : CollectFeeMode.InputOnly,
      activationType,
      activationPoint: activationPoint != null ? some(activationPoint) : none(),
      hasAlphaVault,
      baseFeePowerFactor: 0,
      creatorPoolOnOffControl: creatorPoolOnOffControl
        ? creatorPoolOnOffControl
        : false,
      padding: new Uint8Array(60),
    };

    const preInstructions: Instruction[] = [];

    const [userTokenX] = await findAssociatedTokenPda({
      mint: tokenX,
      owner: creatorKey.address,
      tokenProgram: tokenXAccount.programAddress,
    });

    const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: creatorKey,
      ata: userTokenX,
      owner: creatorKey.address,
      mint: tokenX,
      tokenProgram: tokenXAccount.programAddress,
    });

    preInstructions.push(createUserTokenXIx);

    const [userTokenY] = await findAssociatedTokenPda({
      mint: tokenY,
      owner: creatorKey.address,
      tokenProgram: tokenYAccount.programAddress,
    });

    const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: creatorKey,
      ata: userTokenY,
      owner: creatorKey.address,
      mint: tokenY,
      tokenProgram: tokenYAccount.programAddress,
    });

    preInstructions.push(createUserTokenYIx);

    const postInstructions: Instruction[] = [];

    // if either mint (tokenX or tokenY) is SOL, wrap a small amount to initialize the wrapped SOL account(s) then unwrap after the pool creation
    if (
      (tokenX === NATIVE_MINT || tokenY === NATIVE_MINT) &&
      !opt?.skipSolWrappingOperation
    ) {
      const wrapAmount = BigInt(1); // 1 lamport

      if (tokenX === NATIVE_MINT) {
        const wrapSOLIxX = wrapSOLInstruction(
          creatorKey,
          userTokenX,
          wrapAmount,
        );
        preInstructions.push(...wrapSOLIxX);
      }
      if (tokenY === NATIVE_MINT) {
        const wrapSOLIxY = wrapSOLInstruction(
          creatorKey,
          userTokenY,
          wrapAmount,
        );
        preInstructions.push(...wrapSOLIxY);
      }

      const unwrapSOLIx = await unwrapSOLInstruction(creatorKey);
      if (unwrapSOLIx) {
        postInstructions.push(unwrapSOLIx);
      }
    }

    const ix = getInitializeCustomizablePermissionlessLbPairInstruction(
      {
        lbPair,
        reserveX,
        reserveY,
        binArrayBitmapExtension,
        tokenMintX: tokenX,
        tokenMintY: tokenY,
        oracle,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        userTokenX,
        userTokenY,
        funder: creatorKey,
        eventAuthority,
        program: programAddress,
        params: ixData,
      },
      { programAddress },
    );

    return { instructions: [...preInstructions, ix, ...postInstructions] };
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
  public static async createLbPair(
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
    const programAddress = getProgramAddress(opt);

    const existsPool = await this.getPairPubkeyIfExists(
      rpc,
      tokenX,
      tokenY,
      binStep,
      baseFactor,
      0,
      undefined,
      undefined,
      opt,
    );

    if (existsPool) {
      throw new Error("Pool already exists");
    }

    const [lbPair] = await deriveLbPair2(
      tokenX,
      tokenY,
      binStep,
      baseFactor,
      programAddress,
    );

    const [reserveX] = await deriveReserve(tokenX, lbPair, programAddress);
    const [reserveY] = await deriveReserve(tokenY, lbPair, programAddress);
    const [oracle] = await deriveOracle(lbPair, programAddress);
    const [eventAuthority] = await deriveEventAuthority(programAddress);

    const activeBinArrayIndex = binIdToBinArrayIndex(activeId);
    const binArrayBitmapExtension = isOverflowDefaultBinArrayBitmap(
      activeBinArrayIndex,
    )
      ? (await deriveBinArrayBitmapExtension(lbPair, programAddress))[0]
      : undefined;

    const ix = getInitializeLbPairInstruction(
      {
        funder,
        lbPair,
        rent: SYSVAR_RENT_ADDRESS,
        reserveX,
        reserveY,
        binArrayBitmapExtension,
        tokenMintX: tokenX,
        tokenMintY: tokenY,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
        oracle,
        presetParameter,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        eventAuthority,
        program: programAddress,
        activeId,
        binStep,
      },
      { programAddress },
    );

    return { instructions: [ix] };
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
  public static async createLbPair2(
    rpc: DlmmRpc,
    funder: TransactionSigner,
    tokenX: Address,
    tokenY: Address,
    presetParameter: Address,
    activeId: number,
    opt?: Opt,
  ): Promise<{ instructions: Instruction[] }> {
    const programAddress = getProgramAddress(opt);

    const [tokenBadgeX] = await deriveTokenBadge(tokenX, programAddress);
    const [tokenBadgeY] = await deriveTokenBadge(tokenY, programAddress);

    const [
      tokenXAccount,
      tokenYAccount,
      tokenBadgeXAccount,
      tokenBadgeYAccount,
    ] = await chunkedGetMultipleAccountInfos(rpc, [
      tokenX,
      tokenY,
      tokenBadgeX,
      tokenBadgeY,
    ]);
    assertAccountExists(tokenXAccount);
    assertAccountExists(tokenYAccount);

    const presetParameterAccount = await fetchEncodedAccount(
      rpc,
      presetParameter,
    );
    if (
      !presetParameterAccount.exists ||
      !containsBytes(
        presetParameterAccount.data,
        PRESET_PARAMETER2_DISCRIMINATOR,
        0,
      )
    )
      throw new Error(`Preset parameter account ${presetParameter} not found`);
    const presetParameterState = decodePresetParameter2(
      presetParameterAccount,
    ).data;

    const existsPool = await this.getPairPubkeyIfExists(
      rpc,
      tokenX,
      tokenY,
      presetParameterState.binStep,
      presetParameterState.baseFactor,
      presetParameterState.baseFeePowerFactor,
      presetParameterState.concreteFunctionType,
      presetParameterState.collectFeeMode,
      {
        cluster: opt?.cluster,
        programAddress: opt?.programAddress,
      },
    );

    if (existsPool) {
      throw new Error("Pool already exists");
    }

    const [lbPair] = await deriveLbPairWithPresetParamWithIndexKey(
      presetParameter,
      tokenX,
      tokenY,
      programAddress,
    );

    const [reserveX] = await deriveReserve(tokenX, lbPair, programAddress);
    const [reserveY] = await deriveReserve(tokenY, lbPair, programAddress);
    const [oracle] = await deriveOracle(lbPair, programAddress);
    const [eventAuthority] = await deriveEventAuthority(programAddress);

    const activeBinArrayIndex = binIdToBinArrayIndex(activeId);
    const binArrayBitmapExtension = isOverflowDefaultBinArrayBitmap(
      activeBinArrayIndex,
    )
      ? (await deriveBinArrayBitmapExtension(lbPair, programAddress))[0]
      : undefined;

    const ix = getInitializeLbPair2Instruction(
      {
        funder,
        lbPair,
        reserveX,
        reserveY,
        binArrayBitmapExtension,
        tokenMintX: tokenX,
        tokenMintY: tokenY,
        tokenBadgeX: tokenBadgeXAccount.exists ? tokenBadgeX : null,
        tokenBadgeY: tokenBadgeYAccount.exists ? tokenBadgeY : null,
        tokenProgramX: tokenXAccount.programAddress,
        tokenProgramY: tokenYAccount.programAddress,
        oracle,
        presetParameter,
        systemProgram: SYSTEM_PROGRAM_ADDRESS,
        eventAuthority,
        program: programAddress,
        params: {
          activeId,
          padding: new Uint8Array(96),
        },
      },
      { programAddress },
    );

    return { instructions: [ix] };
  }

  /**
   * The function `refetchStates` retrieves and updates various states and data related to bin arrays
   * and lb pairs.
   */
  public async refetchStates(): Promise<void> {
    const binArrayBitmapExtensionPubkey = (
      await deriveBinArrayBitmapExtension(this.pubkey, this.programAddress)
    )[0];

    const [
      lbPairAccountInfo,
      binArrayBitmapExtensionAccountInfo,
      reserveXAccountInfo,
      reserveYAccountInfo,
      mintXAccountInfo,
      mintYAccountInfo,
      reward0VaultAccountInfo,
      reward1VaultAccountInfo,
      rewardMint0AccountInfo,
      rewardMint1AccountInfo,
      clockAccountInfo,
    ] = await chunkedGetMultipleAccountInfos(this.rpc, [
      this.pubkey,
      binArrayBitmapExtensionPubkey,
      this.lbPair.reserveX,
      this.lbPair.reserveY,
      this.lbPair.tokenXMint,
      this.lbPair.tokenYMint,
      this.lbPair.rewardInfos[0].vault,
      this.lbPair.rewardInfos[1].vault,
      this.lbPair.rewardInfos[0].mint,
      this.lbPair.rewardInfos[1].mint,
      SYSVAR_CLOCK_ADDRESS,
    ]);
    assertAccountExists(lbPairAccountInfo);
    assertAccountExists(reserveXAccountInfo);
    assertAccountExists(reserveYAccountInfo);
    assertAccountExists(mintXAccountInfo);
    assertAccountExists(mintYAccountInfo);
    assertAccountExists(reward0VaultAccountInfo);
    assertAccountExists(reward1VaultAccountInfo);
    assertAccountExists(rewardMint0AccountInfo);
    assertAccountExists(rewardMint1AccountInfo);
    assertAccountExists(clockAccountInfo);

    const lbPairState = decodeLbPair(lbPairAccountInfo).data;
    if (binArrayBitmapExtensionAccountInfo.exists) {
      const binArrayBitmapExtensionState = decodeBinArrayBitmapExtension(
        binArrayBitmapExtensionAccountInfo,
      ).data;

      if (binArrayBitmapExtensionState) {
        this.binArrayBitmapExtension = {
          account: binArrayBitmapExtensionState,
          publicKey: binArrayBitmapExtensionPubkey,
        };
      }
    }

    const reserveXBalance = decodeToken(reserveXAccountInfo).data;
    const reserveYBalance = decodeToken(reserveYAccountInfo).data;

    const [
      tokenXTransferHook,
      tokenYTransferHook,
      reward0TransferHook,
      reward1TransferHook,
    ] = await Promise.all([
      getExtraAccountMetasForTransferHook(
        this.rpc,
        lbPairState.tokenXMint,
        mintXAccountInfo,
      ),
      getExtraAccountMetasForTransferHook(
        this.rpc,
        lbPairState.tokenYMint,
        mintYAccountInfo,
      ),
      rewardMint0AccountInfo
        ? getExtraAccountMetasForTransferHook(
            this.rpc,
            lbPairState.rewardInfos[0].mint,
            rewardMint0AccountInfo,
          )
        : [],
      rewardMint1AccountInfo
        ? getExtraAccountMetasForTransferHook(
            this.rpc,
            lbPairState.rewardInfos[1].mint,
            rewardMint1AccountInfo,
          )
        : [],
    ]);

    const mintX = decodeMint(mintXAccountInfo);

    const mintY = decodeMint(mintYAccountInfo);

    this.tokenX = {
      amount: reserveXBalance.amount,
      mint: mintX,
      publicKey: lbPairState.tokenXMint,
      reserve: lbPairState.reserveX,
      owner: mintXAccountInfo.programAddress,
      transferHookAccountMetas: tokenXTransferHook,
    };

    this.tokenY = {
      amount: reserveYBalance.amount,
      mint: mintY,
      publicKey: lbPairState.tokenYMint,
      reserve: lbPairState.reserveY,
      owner: mintYAccountInfo.programAddress,
      transferHookAccountMetas: tokenYTransferHook,
    };

    this.rewards[0] = null;
    this.rewards[1] = null;

    if (lbPairState.rewardInfos[0].mint !== DEFAULT_ADDRESS) {
      this.rewards[0] = {
        publicKey: lbPairState.rewardInfos[0].mint,
        reserve: lbPairState.rewardInfos[0].vault,
        mint: decodeMint(rewardMint0AccountInfo),
        amount: decodeToken(reward0VaultAccountInfo).data.amount,
        owner: rewardMint0AccountInfo.programAddress,
        transferHookAccountMetas: reward0TransferHook,
      };
    }

    if (lbPairState.rewardInfos[1].mint !== DEFAULT_ADDRESS) {
      this.rewards[1] = {
        publicKey: lbPairState.rewardInfos[1].mint,
        reserve: lbPairState.rewardInfos[1].vault,
        mint: decodeMint(rewardMint1AccountInfo),
        amount: decodeToken(reward1VaultAccountInfo).data.amount,
        owner: rewardMint1AccountInfo.programAddress,
        transferHookAccountMetas: reward1TransferHook,
      };
    }

    const clock = ClockLayout.decode(clockAccountInfo.data) as Clock;
    this.clock = clock;

    this.lbPair = lbPairState;
  }

  /**
   * Set the status of a permissionless LB pair to either enabled or disabled. This require pool field `creator_pool_on_off_control` to be true and type `CustomizablePermissionless`.
   * Pool creator can enable/disable the pair anytime before the pool is opened / activated. Once the pool activation time is passed, the pool creator can only enable the pair.
   * Useful for token launches which do not have fixed activation time.
   * @param enable If true, the pair will be enabled. If false, the pair will be disabled.
   * @param creator The signer of the pool creator.
   * @returns a Promise that resolves to the instructions.
   */
  public async setPairStatusPermissionless(
    enable: boolean,
    creator: TransactionSigner,
  ) {
    const status: PairStatus = enable ? 0 : 1; // 0 = enable, 1 = disable

    const ix = getSetPairStatusPermissionlessInstruction(
      {
        lbPair: this.pubkey,
        signer: creator,
        status,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [ix] };
  }

  /**
   * The function `getBinArrays` returns an array of `BinArrayAccount` objects
   * @returns a Promise that resolves to an array of BinArrayAccount objects.
   */
  public async getBinArrays(): Promise<BinArrayAccount[]> {
    return DLMM.fetchProgramAccounts(
      this.rpc,
      this.programAddress,
      "binArray",
      getBinArrayDecoder(),
      [binArrayLbPairFilter(this.pubkey)],
    );
  }

  /**
   * The function `getBinArrayAroundActiveBin` retrieves a specified number of `BinArrayAccount`
   * objects from the blockchain, based on the active bin and its surrounding bin arrays.
   * @param
   *    swapForY - The `swapForY` parameter is a boolean value that indicates whether the swap is using quote token as input.
   *    [count=4] - The `count` parameter is the number of bin arrays to retrieve on left and right respectively. By default, it is set to 4.
   * @returns an array of `BinArrayAccount` objects.
   */
  public async getBinArrayForSwap(
    swapForY: boolean,
    count = 4,
  ): Promise<BinArrayAccount[]> {
    await this.refetchStates();

    const binArraysPubkey = new Set<Address>();

    let shouldStop = false;
    let activeIdToLoop = this.lbPair.activeId;

    while (!shouldStop) {
      const binArrayIndex = findNextBinArrayIndexWithLiquidity(
        swapForY,
        activeIdToLoop,
        this.lbPair,
        this.binArrayBitmapExtension?.account ?? null,
      );
      if (binArrayIndex === null) shouldStop = true;
      else {
        const [binArrayPubKey] = await deriveBinArray(
          this.pubkey,
          binArrayIndex,
          this.programAddress,
        );
        binArraysPubkey.add(binArrayPubKey);

        const [lowerBinId, upperBinId] =
          getBinArrayLowerUpperBinId(binArrayIndex);
        activeIdToLoop = swapForY
          ? Number(lowerBinId) - 1
          : Number(upperBinId) + 1;
      }

      if (binArraysPubkey.size === count) shouldStop = true;
    }

    const accountsToFetch = Array.from(binArraysPubkey);

    const binArraysAccInfoBuffer = await chunkedGetMultipleAccountInfos(
      this.rpc,
      accountsToFetch,
    );

    const binArrays: BinArrayAccount[] = await Promise.all(
      binArraysAccInfoBuffer.map(async (accInfo, idx) => {
        const account = decodeBinArray(existingAccount(accInfo)).data;
        const publicKey = accountsToFetch[idx];
        return {
          account,
          publicKey,
        };
      }),
    );

    return binArrays;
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
  public async getBinsAroundActiveBin(
    numberOfBinsToTheLeft: number,
    numberOfBinsToTheRight: number,
  ): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
    const lowerBinId = this.lbPair.activeId - numberOfBinsToTheLeft - 1;
    const upperBinId = this.lbPair.activeId + numberOfBinsToTheRight + 1;

    const bins = await this.getBins(
      this.pubkey,
      lowerBinId,
      upperBinId,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
    );

    return { activeBin: this.lbPair.activeId, bins };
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
  public async getBinsBetweenMinAndMaxPrice(
    minPrice: number,
    maxPrice: number,
  ): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
    const lowerBinId = this.getBinIdFromPrice(minPrice, true) - 1;
    const upperBinId = this.getBinIdFromPrice(maxPrice, false) + 1;

    const bins = await this.getBins(
      this.pubkey,
      lowerBinId,
      upperBinId,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
    );

    return { activeBin: this.lbPair.activeId, bins };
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
  public async getBinsBetweenLowerAndUpperBound(
    lowerBinId: number,
    upperBinId: number,
    lowerBinArray?: BinArray,
    upperBinArray?: BinArray,
  ): Promise<{ activeBin: number; bins: BinLiquidity[] }> {
    const bins = await this.getBins(
      this.pubkey,
      lowerBinId,
      upperBinId,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
      lowerBinArray,
      upperBinArray,
    );

    return { activeBin: this.lbPair.activeId, bins };
  }

  /**
   * Reads the ScaledUiAmount multipliers of both mints of this pair, at the
   * timestamp of the clock that this instance was loaded with.
   *
   * @return The scale for this pair. It is an scale instance with default multiplier if neither mint carries the extension.
   */
  private getTokenScale(): TokenScale {
    return TokenScale.fromMints(
      this.tokenX.mint,
      this.tokenY.mint,
      Number(this.clock.unixTimestamp),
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
    const rawPrice = this.getTokenScale().unscalePrice(new Decimal(price));

    return this.toPricePerLamport(rawPrice.toNumber());
  }

  /**
   * Scaled version of {@link fromPricePerLamport}
   * @param {number} pricePerLamport
   * @returns {string} scaled (displayed) real price of bin
   */
  public fromPricePerLamportScale(pricePerLamport: number): string {
    return this.getTokenScale()
      .scalePrice(new Decimal(this.fromPricePerLamport(pricePerLamport)))
      .toString();
  }

  /**
   * The function retrieves the active bin ID and its corresponding price.
   * @returns an object with two properties: "binId" which is a number, and "price" which is a string.
   */
  public async getActiveBin(): Promise<BinLiquidity> {
    const { activeId } = (await fetchLbPair(this.rpc, this.pubkey)).data;
    const [activeBinState] = await this.getBins(
      this.pubkey,
      activeId,
      activeId,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
    );
    return activeBinState;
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
  public async getLimitOrderByUserAndLbPair(
    userPubKey: Address,
  ): Promise<ParsedLimitOrderWithPubkey[]> {
    const limitOrderAccounts = await chunkedGetProgramAccounts(
      this.rpc,
      this.programAddress,
      [
        limitOrderFilter(),
        limitOrderOwnerFilter(userPubKey),
        limitOrderLbPairFilter(this.pubkey),
      ],
    );

    const limitOrders: ILimitOrder[] = limitOrderAccounts.map(
      ({ account, pubkey }) => {
        return wrapLimitOrder(pubkey, account);
      },
    );

    const binArrayPubkeysSet = new Set<Address>();

    await Promise.all(
      limitOrders.map(async (lo) => {
        const binArrayPubkeys = await lo.getBinArrayKeysCoverage(
          this.programAddress,
        );

        binArrayPubkeys.forEach((key) => {
          binArrayPubkeysSet.add(key);
        });
      }),
    );

    const binArrayPubkeyArrays = Array.from(binArrayPubkeysSet);

    const lbPairAndBinArrays = await chunkedGetMultipleAccountInfos(this.rpc, [
      this.pubkey,
      SYSVAR_CLOCK_ADDRESS,
      ...binArrayPubkeyArrays,
    ]);

    const [lbPairAccInfo, clockAccInfo, ...binArraysAccInfo] =
      lbPairAndBinArrays;

    const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);
    const lbPairState = decodeLbPair(existingAccount(lbPairAccInfo)).data;

    const binArrayMap = new Map<string, BinArray>();

    for (let i = 0; i < binArraysAccInfo.length; i++) {
      const binArrayPubkey = binArrayPubkeyArrays[i];
      const binArrayAccInfo = binArraysAccInfo[i];
      const binArrayState = decodeBinArray(
        existingAccount(binArrayAccInfo),
      ).data;
      binArrayMap.set(binArrayPubkey, binArrayState);
    }

    const parsedLimitOrder: ParsedLimitOrderWithPubkey[] = await Promise.all(
      limitOrders.map(async (lo) => {
        const parsedLo = await lo.parseInfo(
          this.programAddress,
          lbPairState,
          this.tokenX.mint,
          this.tokenY.mint,
          clock,
          binArrayMap,
        );

        return {
          publicKey: lo.address(),
          limitOrderData: parsedLo,
        };
      }),
    );

    return parsedLimitOrder;
  }

  /**
   * Fetches and parses a single limit order by address for the current LB pair.
   *
   * This method loads the limit order account, the LB pair state, clock sysvar,
   * and all required bin arrays to produce a parsed limit order view.
   * @param {Address} limitOrder - The public key of the limit order account.
   * @returns A Promise that resolves to the parsed limit order with its public key.
   */
  public async getLimitOrder(
    limitOrder: Address,
  ): Promise<ParsedLimitOrderWithPubkey> {
    const limitOrderAccount = await fetchEncodedAccount(this.rpc, limitOrder);

    const limitOrderState = wrapLimitOrder(
      limitOrder,
      existingAccount(limitOrderAccount),
    );

    const binArrayPubkeyArrays = await limitOrderState.getBinArrayKeysCoverage(
      this.programAddress,
    );

    const lbPairAndBinArrays = await chunkedGetMultipleAccountInfos(this.rpc, [
      this.pubkey,
      SYSVAR_CLOCK_ADDRESS,
      ...binArrayPubkeyArrays,
    ]);

    const [lbPairAccInfo, clockAccInfo, ...binArraysAccInfo] =
      lbPairAndBinArrays;

    const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);
    const lbPairState = decodeLbPair(existingAccount(lbPairAccInfo)).data;

    const binArrayMap = new Map<string, BinArray>();

    for (let i = 0; i < binArraysAccInfo.length; i++) {
      const binArrayPubkey = binArrayPubkeyArrays[i];
      const binArrayAccInfo = binArraysAccInfo[i];
      const binArrayState = decodeBinArray(
        existingAccount(binArrayAccInfo),
      ).data;
      binArrayMap.set(binArrayPubkey, binArrayState);
    }

    const parsedLo = await limitOrderState.parseInfo(
      this.programAddress,
      lbPairState,
      this.tokenX.mint,
      this.tokenY.mint,
      clock,
      binArrayMap,
    );

    return {
      publicKey: limitOrder,
      limitOrderData: parsedLo,
    };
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
  public async getPositionsByUserAndLbPair(
    userPubKey?: Address,
    getPositionsOpt?: GetPositionsOpt,
  ): Promise<{
    activeBin: BinLiquidity;
    userPositions: Array<LbPosition>;
  }> {
    const promiseResults = await Promise.all([
      this.getActiveBin(),
      userPubKey &&
        chunkedGetProgramAccounts(
          this.rpc,
          this.programAddress,
          [
            positionV2Filter(),
            positionOwnerFilter(userPubKey),
            positionLbPairFilter(this.pubkey),
          ],
          getPositionsOpt?.chunkSize,
          getPositionsOpt?.onChunkFetched,
          getPositionsOpt?.isParallelExecution,
        ),
    ]);

    const [activeBin, positionsV2] = promiseResults;

    if (!activeBin) {
      throw new Error("Error fetching active bin");
    }

    if (!userPubKey) {
      return {
        activeBin,
        userPositions: [],
      };
    }

    const positions = [
      ...positionsV2.map((p) => wrapPosition(p.pubkey, p.account)),
    ];

    if (!positions) {
      throw new Error("Error fetching positions");
    }

    const binArrayPubkeySetV2 = new Set<Address>();
    await Promise.all(
      positions.map(async (position) => {
        const binArrayKeys = await position.getBinArrayKeysCoverage(
          this.programAddress,
        );

        binArrayKeys.forEach((key) => {
          binArrayPubkeySetV2.add(key);
        });
      }),
    );

    const binArrayPubkeyArrayV2 = Array.from(binArrayPubkeySetV2);

    const lbPairAndBinArrays = await chunkedGetMultipleAccountInfos(this.rpc, [
      this.pubkey,
      SYSVAR_CLOCK_ADDRESS,
      ...binArrayPubkeyArrayV2,
    ]);

    const [lbPairAccInfo, clockAccInfo, ...binArraysAccInfo] =
      lbPairAndBinArrays;

    const positionBinArraysMapV2 = new Map();
    for (let i = 0; i < binArraysAccInfo.length; i++) {
      const binArrayPubkey = binArrayPubkeyArrayV2[i];
      const binArrayAccBufferV2 = binArraysAccInfo[i];
      if (binArrayAccBufferV2.exists) {
        const binArrayAccInfo = decodeBinArray(binArrayAccBufferV2).data;
        positionBinArraysMapV2.set(binArrayPubkey, binArrayAccInfo);
      }
    }

    if (!lbPairAccInfo.exists)
      throw new Error(`LB Pair account ${this.pubkey} not found`);

    const lbPair = decodeLbPair(lbPairAccInfo).data;

    const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

    const userPositions = await Promise.all(
      positions.map(async (position) => {
        return {
          publicKey: position.address(),
          positionData: await DLMM.processPosition(
            this.programAddress,
            lbPair,
            clock,
            position,
            this.tokenX.mint,
            this.tokenY.mint,
            this.rewards[0]?.mint,
            this.rewards[1]?.mint,
            positionBinArraysMapV2,
          ),
          version: position.version(),
        };
      }),
    );

    return {
      activeBin,
      userPositions,
    };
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

  public async quoteExtendPosition(
    currentMinBinId: number,
    currentMaxBinId: number,
    binCountToExpand: number,
  ) {
    const positionExtendCost = await getPositionExpandRentExemption(
      currentMinBinId,
      currentMaxBinId,
      this.rpc,
      binCountToExpand,
    );

    const lowerBinArrayIndex = binIdToBinArrayIndex(currentMinBinId);
    const upperBinArrayIndex = binIdToBinArrayIndex(
      currentMaxBinId + binCountToExpand,
    );

    const binArraysCount = (
      await this.binArraysToBeCreate(lowerBinArrayIndex, upperBinArrayIndex)
    ).length;

    const binArrayCost = new Decimal(binArraysCount).mul(
      new Decimal(BIN_ARRAY_FEE),
    );

    return {
      positionExtendCost: new Decimal(positionExtendCost.toString()).div(
        new Decimal(LAMPORTS_PER_SOL),
      ),
      binArrayCost,
    };
  }

  public async quoteCreatePosition({ strategy }: TQuoteCreatePositionParams) {
    const { minBinId, maxBinId } = strategy;

    const binCount = maxBinId - minBinId + 1;
    let positionCount = Math.floor(binCount / Number(MAX_BINS_PER_POSITION));
    if (binCount % Number(MAX_BINS_PER_POSITION) > 0) {
      positionCount++;
    }

    let positionReallocCost = 0;

    let nextLowerBinId = minBinId;
    for (let i = 0; i < positionCount; i++) {
      const lowerBinId = nextLowerBinId;
      const upperBinId = Math.min(
        maxBinId,
        lowerBinId + Number(DEFAULT_BIN_PER_POSITION) - 1,
      );

      const maxUpperBinId = Math.min(
        maxBinId,
        lowerBinId + Number(MAX_BINS_PER_POSITION) - 1,
      );

      const binToExpand = maxUpperBinId - upperBinId;
      const { positionExtendCost } = await this.quoteExtendPosition(
        lowerBinId,
        upperBinId,
        binToExpand,
      );

      positionReallocCost += positionExtendCost.toNumber();
      nextLowerBinId = maxUpperBinId + 1;
    }

    const lowerBinArrayIndex = binIdToBinArrayIndex(minBinId);
    const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);
    const upperBinArrayIndex =
      maxBinArrayIndex > lowerBinArrayIndex + 1n
        ? maxBinArrayIndex
        : lowerBinArrayIndex + 1n;

    let bitmapExtensionCost = 0;
    if (
      isOverflowDefaultBinArrayBitmap(lowerBinArrayIndex) ||
      isOverflowDefaultBinArrayBitmap(upperBinArrayIndex)
    ) {
      bitmapExtensionCost = BIN_ARRAY_BITMAP_FEE;
    }

    const binArraysCount = (
      await this.binArraysToBeCreate(lowerBinArrayIndex, upperBinArrayIndex)
    ).length;

    const transactionCount = Math.ceil(
      (maxBinId - minBinId + 1) / Number(DEFAULT_BIN_PER_POSITION),
    );

    const binArrayCost = binArraysCount * BIN_ARRAY_FEE;

    return {
      positionCount,
      positionCost: positionCount * POSITION_FEE,
      positionReallocCost,
      bitmapExtensionCost,
      binArraysCount,
      binArrayCost,
      transactionCount,
    };
  }

  /**
   * Quote the cost to create a limit order
   * @param bins - Array of bin IDs (absolute, or relative offsets from active bin if relativeBin is set) to place limit orders in.
   * @param relativeBin - When set, the `bin.id` in `params.bins` will be treated as relative to the current active bin, which mean bin.id = bin.id + activeId. Otherwise, it will be absolute bin id.
   */
  public async quoteCreateLimitOrder({
    bins,
    relativeBin,
  }: {
    bins: { id: number }[];
    relativeBin?: { activeId: number };
  }) {
    const binCount = bins.length;

    if (binCount <= 0 || binCount > Number(MAX_BIN_PER_LIMIT_ORDER)) {
      throw new Error(
        `Bin count must be between 1 and ${Number(MAX_BIN_PER_LIMIT_ORDER)}`,
      );
    }

    if (new Set(bins.map(({ id }) => id)).size !== binCount) {
      throw new Error("Bin IDs must be unique");
    }

    const resolvedBinIds = bins.map((bin) =>
      relativeBin == null ? bin.id : bin.id + relativeBin.activeId,
    );

    const { binArrayBitmapExtension, binArrayAccountMetas } =
      await getBinArrayInfoForNonContiguousBinIds(
        resolvedBinIds,
        this.programAddress,
        this.pubkey,
      );

    const requireBitmapExtension = binArrayBitmapExtension !== null;

    const limitOrderAccountSize =
      8 + LIMIT_ORDER_MIN_SIZE + binCount * LIMIT_ORDER_BIN_DATA_SIZE;
    const limitOrderCost = await this.rpc
      .getMinimumBalanceForRentExemption(BigInt(limitOrderAccountSize))
      .send();

    const binArrayPubkeys = binArrayAccountMetas.map((acc) => acc.address);
    const accountsToFetch = [...binArrayPubkeys];

    if (requireBitmapExtension) {
      accountsToFetch.push(binArrayBitmapExtension);
    }

    const accounts = await chunkedGetMultipleAccountInfos(
      this.rpc,
      accountsToFetch,
    );

    const binArrayAccounts = accounts.splice(0, binArrayPubkeys.length);
    const bitmapExtensionAccount = accounts.splice(0, accounts.length).pop();

    const uninitializedBinArrayCount = binArrayAccounts.filter(
      (acc) => !acc.exists,
    ).length;

    let bitmapExtensionCost = 0;
    if (requireBitmapExtension && !bitmapExtensionAccount.exists) {
      bitmapExtensionCost = BIN_ARRAY_BITMAP_FEE;
    }

    const binArrayCost = uninitializedBinArrayCount * BIN_ARRAY_FEE;

    return {
      limitOrderCost: Number(limitOrderCost) / LAMPORTS_PER_SOL,
      binArraysCount: uninitializedBinArrayCount,
      binArrayCost,
      bitmapExtensionCost,
    };
  }

  /**
   * Creates an empty position and initializes the corresponding bin arrays if needed.
   * @param param0 The settings of the requested new position.
   * @returns A promise that resolves into the instructions for creating the requested position.
   */
  public async createEmptyPosition({
    positionPubKey,
    minBinId,
    maxBinId,
    user,
  }: {
    positionPubKey: TransactionSigner;
    minBinId: number;
    maxBinId: number;
    user: TransactionSigner;
  }) {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const createPositionIx = getInitializePositionInstruction(
      {
        payer: user,
        position: positionPubKey,
        lbPair: this.pubkey,
        owner: user,
        rent: SYSVAR_RENT_ADDRESS,
        eventAuthority,
        program: this.programAddress,
        lowerBinId: minBinId,
        width: maxBinId - minBinId + 1,
      },
      { programAddress: this.programAddress },
    );

    const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);

    const createBinArrayIxs = await this.createBinArraysIfNeeded(
      binArrayIndexes,
      user,
    );

    const instructions = [createPositionIx, ...createBinArrayIxs];

    return { instructions };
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
  public async getPosition(positionPubKey: Address): Promise<LbPosition> {
    const positionAccountInfo = await fetchEncodedAccount(
      this.rpc,
      positionPubKey,
    );

    if (!positionAccountInfo.exists) {
      throw new Error(`Position account ${positionPubKey} not found`);
    }

    let position: IPosition = wrapPosition(positionPubKey, positionAccountInfo);

    const binArrayKeys = await position.getBinArrayKeysCoverage(
      this.programAddress,
    );

    const [lbPairAccInfo, clockAccInfo, ...binArrayAccountsInfo] =
      await chunkedGetMultipleAccountInfos(this.rpc, [
        this.pubkey,
        SYSVAR_CLOCK_ADDRESS,
        ...binArrayKeys,
      ]);

    const lbPair = decodeLbPair(existingAccount(lbPairAccInfo)).data;
    const clock: Clock = ClockLayout.decode(existingAccount(clockAccInfo).data);

    const binArrayMap = new Map<String, BinArray>();

    for (let i = 0; i < binArrayAccountsInfo.length; i++) {
      const binArrayAccountInfo = binArrayAccountsInfo[i];
      if (binArrayAccountInfo.exists) {
        const binArrayState = decodeBinArray(binArrayAccountInfo).data;

        binArrayMap.set(binArrayKeys[i], binArrayState);
      }
    }

    return {
      publicKey: positionPubKey,
      positionData: await DLMM.processPosition(
        this.programAddress,
        lbPair,
        clock,
        position,
        this.tokenX.mint,
        this.tokenY.mint,
        this.rewards[0]?.mint,
        this.rewards[1]?.mint,
        binArrayMap,
      ),
      version: position.version(),
    };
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
  public async initializeMultiplePositionAndAddLiquidityByStrategy2(
    positionKeypairGenerator: (count: number) => Promise<TransactionSigner[]>,
    totalXAmount: bigint,
    totalYAmount: bigint,
    strategy: StrategyParameters,
    owner: TransactionSigner,
    payer: TransactionSigner,
    slippagePercentage: number,
    altAddress?: Address,
  ): Promise<InitializeMultiplePositionAndAddLiquidityByStrategyResponse2> {
    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippagePercentage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const { minBinId, maxBinId } = strategy;

    const binCount = getBinCount(minBinId, maxBinId);

    const defaultAltAddressString =
      altAddress ?? ALT_ADDRESS[this.opt?.cluster];

    if (defaultAltAddressString) {
      altAddress = address(defaultAltAddressString);
    }

    const maxResizeIxAllowed = altAddress ? 5 : 3; // 525:343 bins will not exceed transaction limit. This is based on worst case where tokens are SOL + token 2022 with hook (1 account)

    const maxBinPerParallelizedPosition =
      Number(DEFAULT_BIN_PER_POSITION) +
      Number(MAX_RESIZE_LENGTH) * maxResizeIxAllowed;

    const positionCount = Math.ceil(binCount / maxBinPerParallelizedPosition);

    const positionKeypairs = await positionKeypairGenerator(positionCount);

    const liquidityStrategyParameters = buildLiquidityStrategyParameters(
      totalXAmount,
      totalYAmount,
      minBinId - this.lbPair.activeId,
      maxBinId - this.lbPair.activeId,
      this.lbPair.binStep,
      strategy.singleSidedX,
      this.lbPair.activeId,
      getLiquidityStrategyParameterBuilder(strategy.strategyType),
    );

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    let startBinId = minBinId;

    const response: InitializeMultiplePositionAndAddLiquidityByStrategyResponse2 =
      { instructionsByPositions: [], lookupTableAddress: altAddress };

    for (const position of positionKeypairs) {
      const txsIxs: Instruction[][] = [];

      const endBinId = Math.min(
        startBinId + maxBinPerParallelizedPosition - 1,
        maxBinId,
      );

      const finalPositionWidth = endBinId - startBinId + 1;

      const initialPositionWidth =
        finalPositionWidth > Number(DEFAULT_BIN_PER_POSITION)
          ? Number(DEFAULT_BIN_PER_POSITION)
          : finalPositionWidth;

      const initPositionIx = getInitializePosition2Instruction(
        {
          position,
          lbPair: this.pubkey,
          owner,
          payer,
          eventAuthority,
          program: this.programAddress,
          lowerBinId: startBinId,
          width: initialPositionWidth,
        },
        { programAddress: this.programAddress },
      );

      const extendPositionIxs: Instruction[] = [];

      let currentEndBinId = startBinId + initialPositionWidth - 1;
      while (true) {
        if (currentEndBinId == endBinId) break;

        currentEndBinId = Math.min(
          currentEndBinId + Number(MAX_RESIZE_LENGTH),
          endBinId,
        );

        const increaseLengthIx = getIncreasePositionLength2Instruction(
          {
            lbPair: this.pubkey,
            position: position.address,
            funder: payer,
            owner,
            eventAuthority,
            program: this.programAddress,
            minimumUpperBinId: currentEndBinId,
          },
          { programAddress: this.programAddress },
        );

        extendPositionIxs.push(increaseLengthIx);
      }

      const addLiquidityIxs = await chunkDepositWithRebalanceEndpoint(
        this,
        strategy,
        slippagePercentage,
        maxActiveBinSlippage,
        position.address,
        startBinId,
        endBinId,
        liquidityStrategyParameters,
        owner,
        payer,
        true,
        this.opt?.skipSolWrappingOperation,
      );

      for (const instructions of addLiquidityIxs) {
        const txIxs: Instruction[] = [];
        txIxs.push(initPositionIx);
        txIxs.push(...extendPositionIxs);
        txIxs.push(...instructions);

        txsIxs.push(txIxs);
      }

      response.instructionsByPositions.push({
        positionKeypair: position,
        transactionInstructions: txsIxs,
      });

      startBinId = endBinId + 1;
    }

    return response;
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
  public async initializeMultiplePositionAndAddLiquidityByStrategy(
    positionKeypairGenerator: (count: number) => Promise<TransactionSigner[]>,
    totalXAmount: bigint,
    totalYAmount: bigint,
    strategy: StrategyParameters,
    owner: TransactionSigner,
    payer: TransactionSigner,
    slippagePercentage: number,
  ): Promise<InitializeMultiplePositionAndAddLiquidityByStrategyResponse> {
    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippagePercentage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const { minBinId, maxBinId } = strategy;
    const binCount = getBinCount(minBinId, maxBinId);
    const positionCount = getPositionCountByBinCount(binCount);

    const positionKeypairs = await positionKeypairGenerator(positionCount);

    const liquidityStrategyParameters = buildLiquidityStrategyParameters(
      totalXAmount,
      totalYAmount,
      minBinId - this.lbPair.activeId,
      maxBinId - this.lbPair.activeId,
      this.lbPair.binStep,
      strategy.singleSidedX,
      this.lbPair.activeId,
      getLiquidityStrategyParameterBuilder(strategy.strategyType),
    );

    const instructionsByPositions = [];
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);
    let startBinId = minBinId;

    const initializeAtaIxs: Instruction[] = [];

    if (this.tokenX.publicKey !== NATIVE_MINT) {
      const [ownerAtaX] = await findAssociatedTokenPda({
        mint: this.tokenX.publicKey,
        owner: owner.address,
        tokenProgram: this.tokenX.owner,
      });
      initializeAtaIxs.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: ownerAtaX,
          owner: owner.address,
          mint: this.tokenX.publicKey,
          tokenProgram: this.tokenX.owner,
        }),
      );
    }

    if (this.tokenY.publicKey !== NATIVE_MINT) {
      const [ownerAtaY] = await findAssociatedTokenPda({
        mint: this.tokenY.publicKey,
        owner: owner.address,
        tokenProgram: this.tokenY.owner,
      });
      initializeAtaIxs.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: ownerAtaY,
          owner: owner.address,
          mint: this.tokenY.publicKey,
          tokenProgram: this.tokenY.owner,
        }),
      );
    }

    for (const position of positionKeypairs) {
      const endBinId = Math.min(
        startBinId + Number(MAX_BINS_PER_POSITION) - 1,
        maxBinId,
      );

      const binCount = getBinCount(startBinId, endBinId);
      const positionWidth = Math.min(
        binCount,
        Number(DEFAULT_BIN_PER_POSITION),
      );

      const initPositionIx = getInitializePositionInstruction(
        {
          position,
          lbPair: this.pubkey,
          owner,
          payer,
          rent: SYSVAR_RENT_ADDRESS,
          eventAuthority,
          program: this.programAddress,
          lowerBinId: startBinId,
          width: positionWidth,
        },
        { programAddress: this.programAddress },
      );

      const chunkedAddLiquidityIx = await chunkDepositWithRebalanceEndpoint(
        this,
        strategy,
        slippagePercentage,
        maxActiveBinSlippage,
        position.address,
        startBinId,
        endBinId,
        liquidityStrategyParameters,
        owner,
        payer,
        false,
        this.opt?.skipSolWrappingOperation,
      );

      instructionsByPositions.push({
        positionKeypair: position,
        initializePositionIx: initPositionIx,
        initializeAtaIxs,
        addLiquidityIxs: chunkedAddLiquidityIx,
      });

      startBinId = endBinId + 1;
    }

    return {
      instructionsByPositions,
    };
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

  public async addLiquidityByStrategyChunkable({
    positionPubKey,
    totalXAmount,
    totalYAmount,
    strategy,
    user,
    slippage,
  }: TAddLiquidityParamsByStrategy): Promise<
    { instructions: Instruction[] }[]
  > {
    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const { minBinId, maxBinId } = strategy;

    const liquidityStrategyParameters = buildLiquidityStrategyParameters(
      totalXAmount,
      totalYAmount,
      minBinId - this.lbPair.activeId,
      maxBinId - this.lbPair.activeId,
      this.lbPair.binStep,
      strategy.singleSidedX,
      this.lbPair.activeId,
      getLiquidityStrategyParameterBuilder(strategy.strategyType),
    );

    const [positionAccount] = await chunkedGetMultipleAccountInfos(this.rpc, [
      positionPubKey,
    ]);
    const position = positionAccount.exists
      ? wrapPosition(positionPubKey, positionAccount)
      : null;
    const heldBinIds: number[] = [];
    if (position) {
      const feeInfos = position.feeInfos();
      const rewardInfos = position.rewardInfos();
      position.liquidityShares().forEach((share, index) => {
        const { feeXPending, feeYPending } = feeInfos[index];
        const amounts = [
          share,
          feeXPending,
          feeYPending,
          ...rewardInfos[index].rewardPendings,
        ];
        if (amounts.some((amount) => amount > 0n)) {
          heldBinIds.push(position.lowerBinId() + index);
        }
      });
    }
    const keepsBins = heldBinIds.length > 0;
    // An empty position moves to the deposit, so it drops the bins on the side it comes from
    const movesDown =
      position !== null && !keepsBins && maxBinId < position.lowerBinId();

    const chunkedAddLiquidityIx = await chunkDepositWithRebalanceEndpoint(
      this,
      strategy,
      slippage ?? 0,
      maxActiveBinSlippage,
      positionPubKey,
      minBinId,
      maxBinId,
      liquidityStrategyParameters,
      user,
      user,
      true,
      this.opt?.skipSolWrappingOperation,
      movesDown ? ShrinkMode.NoShrinkLeft : ShrinkMode.NoShrinkRight,
    );

    if (position) {
      // Each chunk below the position continues from the one above it
      const chunksBelow = chunkBinRange(minBinId, maxBinId).filter(
        ({ lowerBinId }) => lowerBinId < position.lowerBinId(),
      ).length;
      chunkedAddLiquidityIx.unshift(
        ...chunkedAddLiquidityIx.splice(0, chunksBelow).reverse(),
      );

      if (keepsBins) {
        const gapAbove = minBinId - position.upperBinId() - 1;
        const gapBelow = position.lowerBinId() - maxBinId - 1;
        // The deposit can only add MAX_RESIZE_LENGTH bins, and needs the bin array of each one
        const growPositionIxs = await this.increasePositionLengthIxs(
          positionPubKey,
          gapAbove > 0 ? ResizeSide.Upper : ResizeSide.Lower,
          Math.max(gapAbove, gapBelow, 0),
          user,
          user,
          false,
        );
        chunkedAddLiquidityIx[0].unshift(...growPositionIxs.flat());
      }

      const extendsBelow = minBinId < position.lowerBinId();
      const emptyBins = extendsBelow
        ? position.upperBinId() -
          Math.max(maxBinId, heldBinIds.at(-1) ?? maxBinId)
        : Math.min(minBinId, heldBinIds[0] ?? minBinId) - position.lowerBinId();
      const excessBins =
        getBinCount(
          Math.min(minBinId, position.lowerBinId()),
          Math.max(maxBinId, position.upperBinId()),
        ) - Number(POSITION_MAX_LENGTH);
      const binsToRemove = Math.min(emptyBins, excessBins);
      // The position cannot pass POSITION_MAX_LENGTH, so empty bins on the other side are removed before it grows
      if ((keepsBins || (extendsBelow && !movesDown)) && binsToRemove > 0) {
        const shrinkPositionTxs = await this.decreasePositionLength(
          positionPubKey,
          extendsBelow ? ResizeSide.Upper : ResizeSide.Lower,
          binsToRemove,
          user,
          false,
        );
        chunkedAddLiquidityIx.unshift(
          shrinkPositionTxs.flatMap(({ instructions }) => instructions),
        );
      }
    }

    return chunkedAddLiquidityIx.map((ixs) => {
      return { instructions: ixs };
    });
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
  public async initializePositionAndAddLiquidityByStrategy({
    positionPubKey,
    totalXAmount,
    totalYAmount,
    strategy,
    user,
    slippage,
  }: TInitializePositionAndAddLiquidityParamsByStrategy) {
    const { maxBinId, minBinId } = strategy;

    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];
    const initializePositionIx = getInitializePositionInstruction(
      {
        payer: user,
        position: positionPubKey,
        lbPair: this.pubkey,
        owner: user,
        rent: SYSVAR_RENT_ADDRESS,
        eventAuthority,
        program: this.programAddress,
        lowerBinId: minBinId,
        width: maxBinId - minBinId + 1,
      },
      { programAddress: this.programAddress },
    );
    preInstructions.push(initializePositionIx);

    const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);

    const binArrayAccountMetas = await getBinArrayAccountMetasCoverage(
      minBinId,
      maxBinId,
      this.pubkey,
      this.programAddress,
    );

    const createBinArrayIxs = await this.createBinArraysIfNeeded(
      binArrayIndexes,
      user,
    );
    preInstructions.push(...createBinArrayIxs);

    const [
      { ataPubKey: userTokenX, ix: createPayerTokenXIx },
      { ataPubKey: userTokenY, ix: createPayerTokenYIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenX.publicKey,
        user.address,
        this.tokenX.owner,
        user,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenY.publicKey,
        user.address,
        this.tokenY.owner,
        user,
      ),
    ]);
    createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
    createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

    if (
      this.tokenX.publicKey === NATIVE_MINT &&
      totalXAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

      preInstructions.push(...wrapSOLIx);
    }

    if (
      this.tokenY.publicKey === NATIVE_MINT &&
      totalYAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

      preInstructions.push(...wrapSOLIx);
    }

    const postInstructions: Array<Instruction> = [];
    if (
      [this.tokenX.publicKey, this.tokenY.publicKey].includes(NATIVE_MINT) &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
    const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

    const useExtension =
      isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
      isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

    const binArrayBitmapExtension = useExtension
      ? (
          await deriveBinArrayBitmapExtension(this.pubkey, this.programAddress)
        )[0]
      : null;

    const activeId = this.lbPair.activeId;

    const strategyParameters: LiquidityParameterByStrategy["strategyParameters"] =
      toStrategyParameters(strategy) as ProgramStrategyParameter;

    const liquidityParams: LiquidityParameterByStrategy = {
      amountX: totalXAmount,
      amountY: totalYAmount,
      activeId,
      maxActiveBinSlippage,
      strategyParameters,
    };

    const addLiquidityAccounts = {
      position: positionPubKey.address,
      lbPair: this.pubkey,
      userTokenX,
      userTokenY,
      reserveX: this.lbPair.reserveX,
      reserveY: this.lbPair.reserveY,
      tokenXMint: this.lbPair.tokenXMint,
      tokenYMint: this.lbPair.tokenYMint,
      binArrayBitmapExtension,
      sender: user,
      tokenXProgram: this.tokenX.owner,
      tokenYProgram: this.tokenY.owner,
      eventAuthority,
      program: this.programAddress,
    };

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(user.address, "toPool", "toPool");

    const addLiquidityIx = getAddLiquidityByStrategy2Instruction(
      {
        ...addLiquidityAccounts,
        liquidityParameter: liquidityParams,
        remainingAccountsInfo: { slices },
      },
      { programAddress: this.programAddress },
    );

    const instructions = [
      ...preInstructions,
      {
        ...addLiquidityIx,
        accounts: [
          ...addLiquidityIx.accounts,
          ...transferHookAccounts,
          ...binArrayAccountMetas,
        ],
      },
      ...postInstructions,
    ];

    return { instructions };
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
  public async initializePositionAndAddLiquidityByWeight({
    positionPubKey,
    totalXAmount,
    totalYAmount,
    xYAmountDistribution,
    user,
    slippage,
  }: TInitializePositionAndAddLiquidityParams): Promise<
    { instructions: Instruction[] } | { instructions: Instruction[] }[]
  > {
    const { lowerBinId, upperBinId, binIds } =
      this.processXYAmountDistribution(xYAmountDistribution);

    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    if (upperBinId >= lowerBinId + Number(DEFAULT_BIN_PER_POSITION)) {
      throw new Error(
        `Position must be within a range of 1 to ${Number(DEFAULT_BIN_PER_POSITION)} bins.`,
      );
    }

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Array<Instruction> = [];
    const initializePositionIx = getInitializePositionInstruction(
      {
        payer: user,
        position: positionPubKey,
        lbPair: this.pubkey,
        owner: user,
        rent: SYSVAR_RENT_ADDRESS,
        eventAuthority,
        program: this.programAddress,
        lowerBinId,
        width: upperBinId - lowerBinId + 1,
      },
      { programAddress: this.programAddress },
    );
    preInstructions.push(initializePositionIx);

    const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
    const [binArrayLower] = await deriveBinArray(
      this.pubkey,
      lowerBinArrayIndex,
      this.programAddress,
    );

    const upperBinArrayIndex = [
      lowerBinArrayIndex + 1n,
      binIdToBinArrayIndex(upperBinId),
    ].reduce((a, b) => (a > b ? a : b));
    const [binArrayUpper] = await deriveBinArray(
      this.pubkey,
      upperBinArrayIndex,
      this.programAddress,
    );

    const createBinArrayIxs = await this.createBinArraysIfNeeded(
      [lowerBinArrayIndex, upperBinArrayIndex],
      user,
    );
    preInstructions.push(...createBinArrayIxs);

    const [
      { ataPubKey: userTokenX, ix: createPayerTokenXIx },
      { ataPubKey: userTokenY, ix: createPayerTokenYIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenX.publicKey,
        user.address,
        this.tokenX.owner,
        user,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenY.publicKey,
        user.address,
        this.tokenY.owner,
        user,
      ),
    ]);
    createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
    createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

    if (
      this.tokenX.publicKey === NATIVE_MINT &&
      totalXAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

      preInstructions.push(...wrapSOLIx);
    }

    if (
      this.tokenY.publicKey === NATIVE_MINT &&
      totalYAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

      preInstructions.push(...wrapSOLIx);
    }

    const postInstructions: Array<Instruction> = [];
    if (
      [this.tokenX.publicKey, this.tokenY.publicKey].includes(NATIVE_MINT) &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const minBinId = Math.min(...binIds);
    const maxBinId = Math.max(...binIds);

    const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
    const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

    const useExtension =
      isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
      isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

    const binArrayBitmapExtension = useExtension
      ? (
          await deriveBinArrayBitmapExtension(this.pubkey, this.programAddress)
        )[0]
      : null;

    const activeId = this.lbPair.activeId;

    const binLiquidityDist: LiquidityParameterByWeight["binLiquidityDist"] =
      toWeightDistribution(
        totalXAmount,
        totalYAmount,
        xYAmountDistribution.map((item) => ({
          binId: item.binId,
          xAmountBpsOfTotal: item.xAmountBpsOfTotal,
          yAmountBpsOfTotal: item.yAmountBpsOfTotal,
        })),
        this.lbPair.binStep,
      );

    if (binLiquidityDist.length === 0) {
      throw new Error("No liquidity to add");
    }

    const liquidityParams: LiquidityParameterByWeight = {
      amountX: totalXAmount,
      amountY: totalYAmount,
      binLiquidityDist,
      activeId,
      maxActiveBinSlippage,
    };

    const addLiquidityAccounts = {
      position: positionPubKey.address,
      lbPair: this.pubkey,
      userTokenX,
      userTokenY,
      reserveX: this.lbPair.reserveX,
      reserveY: this.lbPair.reserveY,
      tokenXMint: this.lbPair.tokenXMint,
      tokenYMint: this.lbPair.tokenYMint,
      binArrayLower,
      binArrayUpper,
      binArrayBitmapExtension,
      sender: user,
      tokenXProgram: TOKEN_PROGRAM_ADDRESS,
      tokenYProgram: TOKEN_PROGRAM_ADDRESS,
      eventAuthority,
      program: this.programAddress,
    };

    const oneSideLiquidityParams: LiquidityOneSideParameter = {
      amount: totalXAmount === 0n ? totalYAmount : totalXAmount,
      activeId,
      maxActiveBinSlippage,
      binLiquidityDist,
    };

    const oneSideAddLiquidityAccounts = {
      binArrayLower,
      binArrayUpper,
      lbPair: this.pubkey,
      binArrayBitmapExtension,
      sender: user,
      position: positionPubKey.address,
      reserve:
        totalXAmount === 0n ? this.lbPair.reserveY : this.lbPair.reserveX,
      tokenMint:
        totalXAmount === 0n ? this.lbPair.tokenYMint : this.lbPair.tokenXMint,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      userToken: totalXAmount === 0n ? userTokenY : userTokenX,
      eventAuthority,
      program: this.programAddress,
    };

    const isOneSideDeposit = totalXAmount === 0n || totalYAmount === 0n;
    const addLiqIx = isOneSideDeposit
      ? getAddLiquidityOneSideInstruction(
          {
            ...oneSideAddLiquidityAccounts,
            liquidityParameter: oneSideLiquidityParams,
          },
          { programAddress: this.programAddress },
        )
      : getAddLiquidityByWeightInstruction(
          { ...addLiquidityAccounts, liquidityParameter: liquidityParams },
          { programAddress: this.programAddress },
        );

    if (xYAmountDistribution.length < MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX) {
      const instructions = [...preInstructions, addLiqIx, ...postInstructions];

      return { instructions };
    }

    const mainInstructions = [addLiqIx];

    const transactions: { instructions: Instruction[] }[] = [];

    if (preInstructions.length) {
      transactions.push({ instructions: preInstructions });
    }

    transactions.push({ instructions: mainInstructions });

    if (postInstructions.length) {
      transactions.push({ instructions: postInstructions });
    }

    return transactions;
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
  public async addLiquidityByStrategy({
    positionPubKey,
    totalXAmount,
    totalYAmount,
    strategy,
    user,
    slippage,
  }: TAddLiquidityParamsByStrategy): Promise<{
    instructions: Instruction[];
  }> {
    const { maxBinId, minBinId } = strategy;

    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];

    const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
    const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

    const useExtension =
      isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
      isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

    const binArrayBitmapExtension = useExtension
      ? (
          await deriveBinArrayBitmapExtension(this.pubkey, this.programAddress)
        )[0]
      : null;

    const strategyParameters: LiquidityParameterByStrategy["strategyParameters"] =
      toStrategyParameters(strategy) as ProgramStrategyParameter;

    const binArrayIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);

    const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
      minBinId,
      maxBinId,
      this.pubkey,
      this.programAddress,
    );

    const createBinArrayIxs = await this.createBinArraysIfNeeded(
      binArrayIndexes,
      user,
    );
    preInstructions.push(...createBinArrayIxs);

    const [
      { ataPubKey: userTokenX, ix: createPayerTokenXIx },
      { ataPubKey: userTokenY, ix: createPayerTokenYIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenX.publicKey,
        user.address,
        this.tokenX.owner,
        user,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenY.publicKey,
        user.address,
        this.tokenY.owner,
        user,
      ),
    ]);

    createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
    createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

    if (
      this.tokenX.publicKey === NATIVE_MINT &&
      totalXAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

      preInstructions.push(...wrapSOLIx);
    }

    if (
      this.tokenY.publicKey === NATIVE_MINT &&
      totalYAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

      preInstructions.push(...wrapSOLIx);
    }

    const postInstructions: Array<Instruction> = [];
    if (
      [this.tokenX.publicKey, this.tokenY.publicKey].includes(NATIVE_MINT) &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const liquidityParams: LiquidityParameterByStrategy = {
      amountX: totalXAmount,
      amountY: totalYAmount,
      activeId: this.lbPair.activeId,
      maxActiveBinSlippage,
      strategyParameters,
    };

    const addLiquidityAccounts = {
      position: positionPubKey,
      lbPair: this.pubkey,
      userTokenX,
      userTokenY,
      reserveX: this.lbPair.reserveX,
      reserveY: this.lbPair.reserveY,
      tokenXMint: this.lbPair.tokenXMint,
      tokenYMint: this.lbPair.tokenYMint,
      binArrayBitmapExtension,
      sender: user,
      tokenXProgram: this.tokenX.owner,
      tokenYProgram: this.tokenY.owner,
      eventAuthority,
      program: this.programAddress,
    };

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(user.address, "toPool", "toPool");

    const addLiquidityIx = getAddLiquidityByStrategy2Instruction(
      {
        ...addLiquidityAccounts,
        liquidityParameter: liquidityParams,
        remainingAccountsInfo: { slices },
      },
      { programAddress: this.programAddress },
    );

    const instructions = [
      ...preInstructions,
      {
        ...addLiquidityIx,
        accounts: [
          ...addLiquidityIx.accounts,
          ...transferHookAccounts,
          ...binArrayAccountsMeta,
        ],
      },
      ...postInstructions,
    ];

    return { instructions };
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
  public async addLiquidityByWeight2(
    {
      positionPubKey,
      totalXAmount,
      totalYAmount,
      xYAmountDistribution,
      user,
      slippage,
    }: TAddLiquidityParams,
    binPerChunk?: number,
  ): Promise<{ instructions: Instruction[] }[]> {
    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const positionAccountInfo = await fetchEncodedAccount(
      this.rpc,
      positionPubKey,
    );
    assertAccountExists(positionAccountInfo);
    if (!containsBytes(positionAccountInfo.data, POSITION_V2_DISCRIMINATOR, 0))
      throw new Error("Invalid account discriminator");
    const positionAccount = decodePositionV2(positionAccountInfo).data;

    const { lowerBinId, upperBinId, binIds } =
      this.processXYAmountDistribution(xYAmountDistribution);

    if (lowerBinId < positionAccount.lowerBinId)
      throw new Error(
        `Lower Bin ID (${lowerBinId}) lower than Position Lower Bin Id (${positionAccount.lowerBinId})`,
      );
    if (upperBinId > positionAccount.upperBinId)
      throw new Error(
        `Upper Bin ID (${upperBinId}) higher than Position Upper Bin Id (${positionAccount.upperBinId})`,
      );

    const [userTokenX] = await findAssociatedTokenPda({
      mint: this.tokenX.mint.address,
      owner: user.address,
      tokenProgram: this.tokenX.owner,
    });

    const [userTokenY] = await findAssociatedTokenPda({
      mint: this.tokenY.mint.address,
      owner: user.address,
      tokenProgram: this.tokenY.owner,
    });

    const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: user,
      ata: userTokenX,
      owner: user.address,
      mint: this.lbPair.tokenXMint,
      tokenProgram: this.tokenX.owner,
    });

    const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: user,
      ata: userTokenY,
      owner: user.address,
      mint: this.lbPair.tokenYMint,
      tokenProgram: this.tokenY.owner,
    });

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const fromBinId = Math.min(...binIds);
    const toBinId = Math.max(...binIds);

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(user.address, "toPool", "toPool");

    const chunkedBinRange = chunkBinRange(fromBinId, toBinId, binPerChunk);
    const groupedInstructions: Instruction[][] = [];
    const remainingXYAmountDistribution = [...xYAmountDistribution];

    for (const { lowerBinId, upperBinId } of chunkedBinRange) {
      const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
        lowerBinId,
        upperBinId,
        this.pubkey,
        this.programAddress,
      );

      const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
      const upperBinArrayIndex = binIdToBinArrayIndex(upperBinId);

      const useExtension =
        isOverflowDefaultBinArrayBitmap(lowerBinArrayIndex) ||
        isOverflowDefaultBinArrayBitmap(upperBinArrayIndex);

      const binArrayBitmapExtension = useExtension
        ? (
            await deriveBinArrayBitmapExtension(
              this.pubkey,
              this.programAddress,
            )
          )[0]
        : null;

      const binCount = upperBinId - lowerBinId + 1;
      const chunkedXYAmountDistribution = remainingXYAmountDistribution.splice(
        0,
        binCount,
      );

      const chunkedQuoteDistribution: { binId: number; yValue: bigint }[] = [];

      let totalChunkedXAmount = 0n;
      let totalChunkedYAmount = 0n;
      let totalYValue = 0n;

      for (let i = 0; i < chunkedXYAmountDistribution.length; i++) {
        const distribution = chunkedXYAmountDistribution[i];

        const yAmount =
          (totalYAmount * BigInt(distribution.yAmountBpsOfTotal)) /
          BigInt(BASIS_POINT_MAX);

        const xAmount =
          (totalXAmount * BigInt(distribution.xAmountBpsOfTotal)) /
          BigInt(BASIS_POINT_MAX);

        const binPrice = getQPriceFromId(
          distribution.binId,
          this.lbPair.binStep,
        );

        const yValueOfX =
          ((totalXAmount * BigInt(distribution.xAmountBpsOfTotal) * binPrice) >>
            BigInt(SCALE_OFFSET)) /
          BigInt(BASIS_POINT_MAX);

        totalChunkedXAmount = totalChunkedXAmount + xAmount;
        totalChunkedYAmount = totalChunkedYAmount + yAmount;
        totalYValue = totalYValue + (yAmount + yValueOfX);

        chunkedQuoteDistribution.push({
          binId: distribution.binId,
          yValue: yValueOfX + yAmount,
        });
      }

      const { activeId } = this.lbPair;
      const isOneSideDeposit =
        totalChunkedXAmount === 0n || totalChunkedYAmount === 0n;

      // By weight, the program deposits one token over the active bin only when that bin holds no other token
      let skipActiveBin = false;
      if (
        isOneSideDeposit &&
        lowerBinId <= activeId &&
        activeId <= upperBinId
      ) {
        const [{ xAmount, yAmount }] = await this.getBins(
          this.pubkey,
          activeId,
          activeId,
          this.tokenX.mint.data.decimals,
          this.tokenY.mint.data.decimals,
        );
        const [deposited, other] =
          totalChunkedYAmount === 0n ? [xAmount, yAmount] : [yAmount, xAmount];
        skipActiveBin = deposited === 0n || other > 0n;
      }

      const chunkedBinLiquidityDistribution = chunkedQuoteDistribution
        .filter(
          ({ binId, yValue }) =>
            yValue > 0n && !(skipActiveBin && binId === activeId),
        )
        .map(({ binId, yValue }) => {
          // Max weight = 65535
          const weight = (yValue * 65_535n) / totalYValue;
          return {
            binId,
            weight: Number(weight),
          };
        })
        .filter(({ weight }) => weight > 0);

      if (chunkedBinLiquidityDistribution.length === 0) continue;

      const preInstructions: Array<Instruction> = [
        createUserTokenXIx,
        createUserTokenYIx,
      ];
      const postInstructions: Array<Instruction> = [];

      const createBinArrayIxs = await this.createBinArraysIfNeeded(
        [lowerBinArrayIndex, upperBinArrayIndex],
        user,
      );
      preInstructions.push(...createBinArrayIxs);

      if (
        this.tokenX.publicKey === NATIVE_MINT &&
        totalChunkedXAmount !== 0n &&
        !this.opt?.skipSolWrappingOperation
      ) {
        const wrapSOLIx = wrapSOLInstruction(
          user,
          userTokenX,
          totalChunkedXAmount,
        );

        preInstructions.push(...wrapSOLIx);
      }

      if (
        this.tokenY.publicKey === NATIVE_MINT &&
        totalChunkedYAmount !== 0n &&
        !this.opt?.skipSolWrappingOperation
      ) {
        const wrapSOLIx = wrapSOLInstruction(
          user,
          userTokenY,
          totalChunkedYAmount,
        );

        preInstructions.push(...wrapSOLIx);
      }

      if (
        [this.tokenX.publicKey, this.tokenY.publicKey].includes(NATIVE_MINT) &&
        !this.opt?.skipSolWrappingOperation
      ) {
        const closeWrappedSOLIx = await unwrapSOLInstruction(user);
        closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
      }

      const addLiqIx = getAddLiquidityByWeight2Instruction(
        {
          position: positionPubKey,
          lbPair: this.pubkey,
          userTokenX,
          userTokenY,
          reserveX: this.lbPair.reserveX,
          reserveY: this.lbPair.reserveY,
          tokenXMint: this.lbPair.tokenXMint,
          tokenYMint: this.lbPair.tokenYMint,
          sender: user,
          tokenXProgram: this.tokenX.owner,
          tokenYProgram: this.tokenY.owner,
          binArrayBitmapExtension,
          eventAuthority,
          program: this.programAddress,
          liquidityParameter: {
            amountX: totalChunkedXAmount,
            amountY: totalChunkedYAmount,
            activeId: this.lbPair.activeId,
            maxActiveBinSlippage,
            binLiquidityDist: chunkedBinLiquidityDistribution,
          },
          remainingAccountsInfo: {
            slices,
          },
        },
        { programAddress: this.programAddress },
      );

      const instruction = [
        ...preInstructions,
        {
          ...addLiqIx,
          accounts: [
            ...addLiqIx.accounts,
            ...transferHookAccounts,
            ...binArrayAccountsMeta,
          ],
        },
        ...postInstructions,
      ];
      groupedInstructions.push(instruction);
    }

    if (groupedInstructions.length === 0) {
      throw new Error("No liquidity to add");
    }

    return groupedInstructions.map((ixs) => {
      return { instructions: ixs };
    });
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
  public async addLiquidityByWeight({
    positionPubKey,
    totalXAmount,
    totalYAmount,
    xYAmountDistribution,
    user,
    slippage,
  }: TAddLiquidityParams): Promise<
    { instructions: Instruction[] } | { instructions: Instruction[] }[]
  > {
    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      slippage,
      this.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const positionAccountInfo = await fetchEncodedAccount(
      this.rpc,
      positionPubKey,
    );
    assertAccountExists(positionAccountInfo);
    if (!containsBytes(positionAccountInfo.data, POSITION_V2_DISCRIMINATOR, 0))
      throw new Error("Invalid account discriminator");
    const positionAccount = decodePositionV2(positionAccountInfo).data;
    const { lowerBinId, upperBinId, binIds } =
      this.processXYAmountDistribution(xYAmountDistribution);

    if (lowerBinId < positionAccount.lowerBinId)
      throw new Error(
        `Lower Bin ID (${lowerBinId}) lower than Position Lower Bin Id (${positionAccount.lowerBinId})`,
      );
    if (upperBinId > positionAccount.upperBinId)
      throw new Error(
        `Upper Bin ID (${upperBinId}) higher than Position Upper Bin Id (${positionAccount.upperBinId})`,
      );

    const minBinId = Math.min(...binIds);
    const maxBinId = Math.max(...binIds);

    const minBinArrayIndex = binIdToBinArrayIndex(minBinId);
    const maxBinArrayIndex = binIdToBinArrayIndex(maxBinId);

    const useExtension =
      isOverflowDefaultBinArrayBitmap(minBinArrayIndex) ||
      isOverflowDefaultBinArrayBitmap(maxBinArrayIndex);

    const binArrayBitmapExtension = useExtension
      ? (
          await deriveBinArrayBitmapExtension(this.pubkey, this.programAddress)
        )[0]
      : null;

    const activeId = this.lbPair.activeId;

    const binLiquidityDist: LiquidityParameterByWeight["binLiquidityDist"] =
      toWeightDistribution(
        totalXAmount,
        totalYAmount,
        xYAmountDistribution.map((item) => ({
          binId: item.binId,
          xAmountBpsOfTotal: item.xAmountBpsOfTotal,
          yAmountBpsOfTotal: item.yAmountBpsOfTotal,
        })),
        this.lbPair.binStep,
      );

    if (binLiquidityDist.length === 0) {
      throw new Error("No liquidity to add");
    }

    const lowerBinArrayIndex = binIdToBinArrayIndex(positionAccount.lowerBinId);
    const [binArrayLower] = await deriveBinArray(
      this.pubkey,
      lowerBinArrayIndex,
      this.programAddress,
    );

    const upperBinArrayIndex = [
      lowerBinArrayIndex + 1n,
      binIdToBinArrayIndex(positionAccount.upperBinId),
    ].reduce((a, b) => (a > b ? a : b));
    const [binArrayUpper] = await deriveBinArray(
      this.pubkey,
      upperBinArrayIndex,
      this.programAddress,
    );

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];
    const createBinArrayIxs = await this.createBinArraysIfNeeded(
      [lowerBinArrayIndex, upperBinArrayIndex],
      user,
    );
    preInstructions.push(...createBinArrayIxs);

    const [
      { ataPubKey: userTokenX, ix: createPayerTokenXIx },
      { ataPubKey: userTokenY, ix: createPayerTokenYIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenX.publicKey,
        user.address,
        this.tokenX.owner,
        user,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenY.publicKey,
        user.address,
        this.tokenY.owner,
        user,
      ),
    ]);
    createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
    createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

    if (
      this.tokenX.publicKey === NATIVE_MINT &&
      totalXAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenX, totalXAmount);

      preInstructions.push(...wrapSOLIx);
    }

    if (
      this.tokenY.publicKey === NATIVE_MINT &&
      totalYAmount !== 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenY, totalYAmount);

      preInstructions.push(...wrapSOLIx);
    }

    const postInstructions: Array<Instruction> = [];
    if (
      [this.tokenX.publicKey, this.tokenY.publicKey].includes(NATIVE_MINT) &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const liquidityParams: LiquidityParameterByWeight = {
      amountX: totalXAmount,
      amountY: totalYAmount,
      binLiquidityDist,
      activeId,
      maxActiveBinSlippage,
    };

    const addLiquidityAccounts = {
      position: positionPubKey,
      lbPair: this.pubkey,
      userTokenX,
      userTokenY,
      reserveX: this.lbPair.reserveX,
      reserveY: this.lbPair.reserveY,
      tokenXMint: this.lbPair.tokenXMint,
      tokenYMint: this.lbPair.tokenYMint,
      binArrayLower,
      binArrayUpper,
      binArrayBitmapExtension,
      sender: user,
      tokenXProgram: TOKEN_PROGRAM_ADDRESS,
      tokenYProgram: TOKEN_PROGRAM_ADDRESS,
      eventAuthority,
      program: this.programAddress,
    };

    const oneSideLiquidityParams: LiquidityOneSideParameter = {
      amount: totalXAmount === 0n ? totalYAmount : totalXAmount,
      activeId,
      maxActiveBinSlippage,
      binLiquidityDist,
    };

    const oneSideAddLiquidityAccounts = {
      binArrayLower,
      binArrayUpper,
      lbPair: this.pubkey,
      binArrayBitmapExtension,
      sender: user,
      position: positionPubKey,
      reserve:
        totalXAmount === 0n ? this.lbPair.reserveY : this.lbPair.reserveX,
      tokenMint:
        totalXAmount === 0n ? this.lbPair.tokenYMint : this.lbPair.tokenXMint,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      userToken: totalXAmount === 0n ? userTokenY : userTokenX,
      eventAuthority,
      program: this.programAddress,
    };

    const isOneSideDeposit = totalXAmount === 0n || totalYAmount === 0n;
    const addLiqIx = isOneSideDeposit
      ? getAddLiquidityOneSideInstruction(
          {
            ...oneSideAddLiquidityAccounts,
            liquidityParameter: oneSideLiquidityParams,
          },
          { programAddress: this.programAddress },
        )
      : getAddLiquidityByWeightInstruction(
          { ...addLiquidityAccounts, liquidityParameter: liquidityParams },
          { programAddress: this.programAddress },
        );

    if (xYAmountDistribution.length < MAX_BIN_LENGTH_ALLOWED_IN_ONE_TX) {
      const instructions = [...preInstructions, addLiqIx, ...postInstructions];

      return { instructions };
    }

    const mainInstructions = [addLiqIx];

    const transactions: { instructions: Instruction[] }[] = [];

    if (preInstructions.length) {
      transactions.push({ instructions: preInstructions });
    }

    transactions.push({ instructions: mainInstructions });

    if (postInstructions.length) {
      transactions.push({ instructions: postInstructions });
    }

    return transactions;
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
  public async removeLiquidity({
    user,
    position,
    fromBinId,
    toBinId,
    bps,
    shouldClaimAndClose = false,
    skipUnwrapSOL = false,
  }: {
    user: TransactionSigner;
    position: Address;
    fromBinId: number;
    toBinId: number;
    bps: number;
    shouldClaimAndClose?: boolean;
    skipUnwrapSOL?: boolean;
  }): Promise<{ instructions: Instruction[] }[]> {
    const positionAccount = await fetchEncodedAccount(this.rpc, position);
    assertAccountExists(positionAccount);

    const positionState = wrapPosition(position, positionAccount);

    const lbPair = positionState.lbPair();
    const owner = positionState.owner();
    const feeOwner = positionState.feeOwner();
    const liquidityShares = positionState.liquidityShares();
    const feeInfos = positionState.feeInfos();
    const rewardInfos = positionState.rewardInfos();

    const binDataWithBinId = liquidityShares.map((share, i) => {
      const feeInfo = feeInfos[i];
      const rewardInfo = rewardInfos[i];
      const hasFees =
        feeInfo && (feeInfo.feeXPending !== 0n || feeInfo.feeYPending !== 0n);
      const hasRewards =
        rewardInfo &&
        rewardInfo.rewardPendings.some((pending) => pending !== 0n);
      return {
        share,
        binId: positionState.lowerBinId() + i,
        hasFeesOrRewards: hasFees || hasRewards,
      };
    });

    const binIdsWithLiquidity = binDataWithBinId.filter((bin) => {
      return bin.share !== 0n;
    });

    const binIdsWithLiquidityOrFees = binDataWithBinId.filter((bin) => {
      return bin.share !== 0n || bin.hasFeesOrRewards;
    });

    const hasLiquidity = binIdsWithLiquidity.length > 0;
    if (!hasLiquidity && !shouldClaimAndClose) {
      throw new Error("No liquidity to remove");
    }

    const activeBins = shouldClaimAndClose
      ? binIdsWithLiquidityOrFees
      : binIdsWithLiquidity;

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const closePositionIx = getClosePositionIfEmptyInstruction(
      {
        rentReceiver: owner, // Must be position owner
        position,
        sender: user,
        eventAuthority,
        program: this.programAddress,
      },
      { programAddress: this.programAddress },
    );

    // The bin arrays of a position that never had liquidity may not exist
    if (activeBins.length === 0) {
      return [{ instructions: [closePositionIx] }];
    }

    const walletToReceiveFee = feeOwner === DEFAULT_ADDRESS ? owner : feeOwner;

    const [[userTokenX], [userTokenY], [feeOwnerTokenX], [feeOwnerTokenY]] =
      await Promise.all([
        findAssociatedTokenPda({
          mint: this.lbPair.tokenXMint,
          owner,
          tokenProgram: this.tokenX.owner,
        }),
        findAssociatedTokenPda({
          mint: this.lbPair.tokenYMint,
          owner,
          tokenProgram: this.tokenY.owner,
        }),
        findAssociatedTokenPda({
          mint: this.lbPair.tokenXMint,
          owner: walletToReceiveFee,
          tokenProgram: this.tokenX.owner,
        }),
        findAssociatedTokenPda({
          mint: this.lbPair.tokenYMint,
          owner: walletToReceiveFee,
          tokenProgram: this.tokenY.owner,
        }),
      ]);

    const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: user,
      ata: userTokenX,
      owner,
      mint: this.lbPair.tokenXMint,
      tokenProgram: this.tokenX.owner,
    });

    const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
      payer: user,
      ata: userTokenY,
      owner,
      mint: this.lbPair.tokenYMint,
      tokenProgram: this.tokenY.owner,
    });

    const createFeeOwnerTokenXIx =
      getCreateAssociatedTokenIdempotentInstruction({
        payer: user,
        ata: feeOwnerTokenX,
        owner: walletToReceiveFee,
        mint: this.lbPair.tokenXMint,
        tokenProgram: this.tokenX.owner,
      });

    const createFeeOwnerTokenYIx =
      getCreateAssociatedTokenIdempotentInstruction({
        payer: user,
        ata: feeOwnerTokenY,
        owner: walletToReceiveFee,
        mint: this.lbPair.tokenYMint,
        tokenProgram: this.tokenY.owner,
      });

    const [
      { slices, accounts: transferHookAccounts },
      { slices: feeSlices, accounts: feeTransferHookAccounts },
    ] = await Promise.all([
      this.getTransferHookAccounts(owner, "fromPool", "fromPool"),
      this.getTransferHookAccounts(walletToReceiveFee, "fromPool", "fromPool"),
    ]);

    // Avoid to attempt to load uninitialized bin array on the program
    const chunkedBinRange = chunkBinIds(
      activeBins
        .map(({ binId }) => binId)
        .filter((binId) => binId >= fromBinId && binId <= toBinId),
    );
    const groupedInstructions: Instruction[][] = [];

    for (const { lowerBinId, upperBinId } of chunkedBinRange) {
      const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
        lowerBinId,
        upperBinId,
        this.pubkey,
        this.programAddress,
      );

      const preInstructions: Array<Instruction> = [];
      const postInstructions: Array<Instruction> = [];

      if (shouldClaimAndClose) {
        const claimSwapFeeIx = getClaimFee2Instruction(
          {
            lbPair: this.pubkey,
            sender: user,
            position,
            reserveX: this.lbPair.reserveX,
            reserveY: this.lbPair.reserveY,
            tokenXMint: this.tokenX.publicKey,
            tokenYMint: this.tokenY.publicKey,
            userTokenX: feeOwnerTokenX,
            userTokenY: feeOwnerTokenY,
            tokenProgramX: this.tokenX.owner,
            tokenProgramY: this.tokenY.owner,
            memoProgram: MEMO_PROGRAM_ID,
            eventAuthority,
            program: this.programAddress,
            minBinId: lowerBinId,
            maxBinId: upperBinId,
            remainingAccountsInfo: {
              slices: feeSlices,
            },
          },
          { programAddress: this.programAddress },
        );

        preInstructions.push(createFeeOwnerTokenXIx);
        preInstructions.push(createFeeOwnerTokenYIx);
        postInstructions.push({
          ...claimSwapFeeIx,
          accounts: [
            ...claimSwapFeeIx.accounts,
            ...feeTransferHookAccounts,
            ...binArrayAccountsMeta,
          ],
        });

        for (let i = 0; i < 2; i++) {
          const rewardInfo = this.lbPair.rewardInfos[i];
          if (!rewardInfo || rewardInfo.mint === DEFAULT_ADDRESS) continue;

          const [userRewardAccount] = await findAssociatedTokenPda({
            mint: rewardInfo.mint,
            owner,
            tokenProgram: this.rewards[i].owner,
          });

          const createUserRewardAccountIx =
            getCreateAssociatedTokenIdempotentInstruction({
              payer: user,
              ata: userRewardAccount,
              owner,
              mint: rewardInfo.mint,
              tokenProgram: this.rewards[i].owner,
            });

          preInstructions.push(createUserRewardAccountIx);

          const { slices, accounts: transferHookAccounts } =
            await this.getRewardTransferHookAccounts(i, owner);

          const claimRewardIx = getClaimReward2Instruction(
            {
              lbPair: this.pubkey,
              sender: user,
              position,
              rewardVault: rewardInfo.vault,
              rewardMint: rewardInfo.mint,
              tokenProgram: this.rewards[i].owner,
              userTokenAccount: userRewardAccount,
              memoProgram: MEMO_PROGRAM_ID,
              eventAuthority,
              program: this.programAddress,
              rewardIndex: BigInt(i),
              minBinId: lowerBinId,
              maxBinId: upperBinId,
              remainingAccountsInfo: {
                slices,
              },
            },
            { programAddress: this.programAddress },
          );

          postInstructions.push({
            ...claimRewardIx,
            accounts: [
              ...claimRewardIx.accounts,
              ...transferHookAccounts,
              ...binArrayAccountsMeta,
            ],
          });
        }

        postInstructions.push(closePositionIx);
      }

      if (
        [this.tokenX.publicKey, this.tokenY.publicKey].includes(NATIVE_MINT) &&
        user.address === owner &&
        !skipUnwrapSOL &&
        !this.opt?.skipSolWrappingOperation
      ) {
        const closeWrappedSOLIx = await unwrapSOLInstruction(user);
        closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
      }

      preInstructions.push(createUserTokenXIx);
      preInstructions.push(createUserTokenYIx);

      const binArrayBitmapExtension = [lowerBinId, upperBinId].some((binId) =>
        isOverflowDefaultBinArrayBitmap(binIdToBinArrayIndex(binId)),
      )
        ? (
            await deriveBinArrayBitmapExtension(
              this.pubkey,
              this.programAddress,
            )
          )[0]
        : null;

      const instructions = [...preInstructions];

      if (hasLiquidity) {
        const removeLiquidityIx = getRemoveLiquidityByRange2Instruction(
          {
            position,
            lbPair,
            userTokenX,
            userTokenY,
            reserveX: this.lbPair.reserveX,
            reserveY: this.lbPair.reserveY,
            tokenXMint: this.tokenX.publicKey,
            tokenYMint: this.tokenY.publicKey,
            binArrayBitmapExtension,
            tokenXProgram: this.tokenX.owner,
            tokenYProgram: this.tokenY.owner,
            sender: user,
            memoProgram: MEMO_PROGRAM_ID,
            eventAuthority,
            program: this.programAddress,
            fromBinId: lowerBinId,
            toBinId: upperBinId,
            bpsToRemove: bps,
            remainingAccountsInfo: {
              slices,
            },
          },
          { programAddress: this.programAddress },
        );

        instructions.push({
          ...removeLiquidityIx,
          accounts: [
            ...removeLiquidityIx.accounts,
            ...transferHookAccounts,
            ...binArrayAccountsMeta,
          ],
        });
      }

      instructions.push(...postInstructions);

      groupedInstructions.push(instructions);
    }

    return groupedInstructions.map((ixs) => {
      return { instructions: ixs };
    });
  }

  /**
   * The `closePositionIfEmpty` function closes a position if it is empty. Else, it does nothing.
   */
  public async closePositionIfEmpty({
    owner,
    position,
  }: {
    owner: TransactionSigner;
    position: LbPosition;
  }): Promise<{ instructions: Instruction[] }> {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const closePositionIfEmptyIx = getClosePositionIfEmptyInstruction(
      {
        rentReceiver: owner.address,
        position: position.publicKey,
        sender: owner,
        eventAuthority,
        program: this.programAddress,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [closePositionIfEmptyIx] };
  }

  /**
   * The `closePosition` function closes a position
   * @param
   *    - `owner`: The owner of the position.
   *    - `position`: The public key of the position account.
   * @returns {Promise<{ instructions: Instruction[] }>}
   */
  public async closePosition({
    owner,
    position,
  }: {
    owner: TransactionSigner;
    position: LbPosition;
  }): Promise<{ instructions: Instruction[] }> {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const closePositionIx = getClosePosition2Instruction(
      {
        rentReceiver: owner.address,
        position: position.publicKey,
        sender: owner,
        eventAuthority,
        program: this.programAddress,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [closePositionIx] };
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
  public swapQuoteExactOut(
    outAmount: bigint,
    swapForY: boolean,
    allowedSlippage: number,
    binArrays: BinArrayAccount[],
    maxExtraBinArrays: number = 0,
  ): SwapQuoteExactOut {
    const currentTimestamp = Number(this.clock.unixTimestamp);

    const [inMint, outMint] = swapForY
      ? [this.tokenX.mint, this.tokenY.mint]
      : [this.tokenY.mint, this.tokenX.mint];

    let outAmountLeft = calculateTransferFeeIncludedAmount(
      outAmount,
      outMint,
      this.clock.epoch,
    ).amount;

    if (maxExtraBinArrays < 0 || maxExtraBinArrays > MAX_EXTRA_BIN_ARRAYS) {
      throw new DlmmSdkError(
        "INVALID_MAX_EXTRA_BIN_ARRAYS",
        `maxExtraBinArrays must be a value between 0 and ${MAX_EXTRA_BIN_ARRAYS}`,
      );
    }

    let vParameterClone = Object.assign({}, this.lbPair.vParameters);
    let activeId = this.lbPair.activeId;

    const binStep = this.lbPair.binStep;
    const sParameters = this.lbPair.parameters;

    const supportLimitOrder = isSupportLimitOrder(this.lbPair);
    const feeOnInput = getFeeMode(this.lbPair, swapForY).feeOnInput;

    DLMM.updateReference(
      activeId,
      vParameterClone,
      sParameters,
      currentTimestamp,
    );

    let startBinId: number | null = null;
    let binArraysForSwap = new Map();
    let actualInAmount: bigint = 0n;
    let feeAmount: bigint = 0n;
    let protocolFeeAmount: bigint = 0n;

    while (outAmountLeft !== 0n) {
      let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
        swapForY,
        activeId,
        this.lbPair,
        this.binArrayBitmapExtension?.account ?? null,
        binArrays,
      );

      if (binArrayAccountToSwap == null) {
        throw new DlmmSdkError(
          "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
          "Insufficient liquidity in binArrays",
        );
      }

      binArraysForSwap.set(binArrayAccountToSwap.publicKey, true);

      if (
        isBinIdWithinBinArray(activeId, binArrayAccountToSwap.account.index)
      ) {
        const bin = getBinFromBinArray(activeId, binArrayAccountToSwap.account);

        const maxOutAmount = getBinMaxAmountOut(
          bin,
          swapForY,
          supportLimitOrder,
        );

        if (maxOutAmount !== 0n) {
          DLMM.updateVolatilityAccumulator(
            vParameterClone,
            sParameters,
            activeId,
          );

          const { amountIn, amountOut, fee, protocolFee } =
            swapExactOutQuoteAtBin(
              bin,
              binStep,
              sParameters,
              vParameterClone,
              outAmountLeft,
              swapForY,
              supportLimitOrder,
              feeOnInput,
            );

          if (amountIn !== 0n) {
            outAmountLeft = outAmountLeft - amountOut;
            actualInAmount = actualInAmount + amountIn;
            feeAmount = feeAmount + fee;
            protocolFeeAmount = protocolFeeAmount + protocolFee;
            startBinId ??= activeId;
          }
        }
      }

      if (outAmountLeft !== 0n) {
        if (swapForY) {
          activeId = activeId - 1;
        } else {
          activeId = activeId + 1;
        }
      }
    }

    const startPrice = getPriceOfBinByBinId(
      startBinId ?? activeId,
      this.lbPair.binStep,
    );
    const endPrice = getPriceOfBinByBinId(activeId, this.lbPair.binStep);

    const priceImpact = startPrice
      .sub(endPrice)
      .abs()
      .div(startPrice)
      .mul(new Decimal(100));

    actualInAmount = calculateTransferFeeIncludedAmount(
      actualInAmount,
      inMint,
      this.clock.epoch,
    ).amount;

    const maxInAmount =
      (actualInAmount * BigInt(BASIS_POINT_MAX + Math.trunc(allowedSlippage))) /
      BigInt(BASIS_POINT_MAX);

    if (maxExtraBinArrays > 0 && maxExtraBinArrays <= MAX_EXTRA_BIN_ARRAYS) {
      const extraBinArrays: Array<Address> = new Array<Address>();

      while (extraBinArrays.length < maxExtraBinArrays) {
        let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
          swapForY,
          activeId,
          this.lbPair,
          this.binArrayBitmapExtension?.account ?? null,
          binArrays,
        );

        if (binArrayAccountToSwap == null) {
          break;
        }

        const binArrayAccountToSwapExisted = binArraysForSwap.has(
          binArrayAccountToSwap.publicKey,
        );

        if (binArrayAccountToSwapExisted) {
          if (swapForY) {
            activeId = activeId - 1;
          } else {
            activeId = activeId + 1;
          }
        } else {
          extraBinArrays.push(binArrayAccountToSwap.publicKey);
          const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
            binArrayAccountToSwap.account.index,
          );

          if (swapForY) {
            activeId = lowerBinId - 1;
          } else {
            activeId = upperBinId + 1;
          }
        }
      }

      // save to binArraysForSwap result
      extraBinArrays.forEach((binArrayPubkey) => {
        binArraysForSwap.set(binArrayPubkey, true);
      });
    }

    const binArraysPubkey = Array.from(binArraysForSwap.keys());

    return {
      inAmount: actualInAmount,
      maxInAmount,
      outAmount,
      priceImpact,
      fee: feeAmount,
      protocolFee: protocolFeeAmount,
      binArraysPubkey,
    };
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
  public swapQuote(
    inAmount: bigint,
    swapForY: boolean,
    allowedSlippage: number,
    binArrays: BinArrayAccount[],
    isPartialFill?: boolean,
    maxExtraBinArrays: number = 0,
  ): SwapQuote {
    const currentTimestamp = Number(this.clock.unixTimestamp);

    if (maxExtraBinArrays < 0 || maxExtraBinArrays > MAX_EXTRA_BIN_ARRAYS) {
      throw new DlmmSdkError(
        "INVALID_MAX_EXTRA_BIN_ARRAYS",
        `maxExtraBinArrays must be a value between 0 and ${MAX_EXTRA_BIN_ARRAYS}`,
      );
    }

    const [inMint, outMint] = swapForY
      ? [this.tokenX.mint, this.tokenY.mint]
      : [this.tokenY.mint, this.tokenX.mint];

    let transferFeeExcludedAmountIn = calculateTransferFeeExcludedAmount(
      inAmount,
      inMint,
      this.clock.epoch,
    ).amount;

    let inAmountLeft = transferFeeExcludedAmountIn;

    let vParameterClone = Object.assign({}, this.lbPair.vParameters);
    let activeId = this.lbPair.activeId;

    const binStep = this.lbPair.binStep;
    const sParameters = this.lbPair.parameters;
    const supportLimitOrder = isSupportLimitOrder(this.lbPair);
    const feeOnInput = getFeeMode(this.lbPair, swapForY).feeOnInput;

    DLMM.updateReference(
      activeId,
      vParameterClone,
      sParameters,
      currentTimestamp,
    );

    let startBin: Bin | null = null;
    let binArraysForSwap = new Map();
    let totalOutAmount: bigint = 0n;
    let feeAmount: bigint = 0n;
    let protocolFeeAmount: bigint = 0n;
    let lastFilledActiveBinId = activeId;

    while (inAmountLeft !== 0n) {
      let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
        swapForY,
        activeId,
        this.lbPair,
        this.binArrayBitmapExtension?.account ?? null,
        binArrays,
      );

      if (binArrayAccountToSwap == null) {
        if (isPartialFill) {
          break;
        } else {
          throw new DlmmSdkError(
            "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
            "Insufficient liquidity in binArrays for swapQuote",
          );
        }
      }

      binArraysForSwap.set(binArrayAccountToSwap.publicKey, true);

      if (
        isBinIdWithinBinArray(activeId, binArrayAccountToSwap.account.index)
      ) {
        const bin = getBinFromBinArray(activeId, binArrayAccountToSwap.account);

        const maxAmountOut = getBinMaxAmountOut(
          bin,
          swapForY,
          supportLimitOrder,
        );

        if (maxAmountOut !== 0n) {
          DLMM.updateVolatilityAccumulator(
            vParameterClone,
            sParameters,
            activeId,
          );

          const { amountIn, amountOut, fee, protocolFee } =
            swapExactInQuoteAtBin(
              bin,
              binStep,
              sParameters,
              vParameterClone,
              inAmountLeft,
              swapForY,
              supportLimitOrder,
              feeOnInput,
            );

          if (amountIn !== 0n) {
            inAmountLeft = inAmountLeft - amountIn;
            totalOutAmount = totalOutAmount + amountOut;
            feeAmount = feeAmount + fee;
            protocolFeeAmount = protocolFeeAmount + protocolFee;

            if (!startBin) {
              startBin = bin;
            }

            lastFilledActiveBinId = activeId;
          }
        }
      }

      if (inAmountLeft !== 0n) {
        if (swapForY) {
          activeId = activeId - 1;
        } else {
          activeId = activeId + 1;
        }
      }
    }

    if (!startBin) {
      // The pool insufficient liquidity
      throw new DlmmSdkError(
        "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY",
        "Insufficient liquidity",
      );
    }

    const actualInAmount = transferFeeExcludedAmountIn - inAmountLeft;

    let transferFeeIncludedInAmount = calculateTransferFeeIncludedAmount(
      actualInAmount,
      inMint,
      this.clock.epoch,
    ).amount;

    transferFeeIncludedInAmount =
      transferFeeIncludedInAmount > inAmount
        ? inAmount
        : transferFeeIncludedInAmount;

    const outAmountWithoutSlippage = getAmountOut(
      startBin,
      actualInAmount -
        computeFeeFromAmount(
          binStep,
          sParameters,
          vParameterClone,
          actualInAmount,
        ),
      swapForY,
    );

    const priceImpact = new Decimal(totalOutAmount.toString())
      .sub(new Decimal(outAmountWithoutSlippage.toString()))
      .div(new Decimal(outAmountWithoutSlippage.toString()))
      .mul(new Decimal(100))
      .abs();

    const endPrice = getPriceOfBinByBinId(
      lastFilledActiveBinId,
      this.lbPair.binStep,
    );

    if (maxExtraBinArrays > 0 && maxExtraBinArrays <= MAX_EXTRA_BIN_ARRAYS) {
      const extraBinArrays: Array<Address> = new Array<Address>();

      while (extraBinArrays.length < maxExtraBinArrays) {
        let binArrayAccountToSwap = findNextBinArrayWithLiquidity(
          swapForY,
          activeId,
          this.lbPair,
          this.binArrayBitmapExtension?.account ?? null,
          binArrays,
        );

        if (binArrayAccountToSwap == null) {
          break;
        }

        const binArrayAccountToSwapExisted = binArraysForSwap.has(
          binArrayAccountToSwap.publicKey,
        );

        if (binArrayAccountToSwapExisted) {
          if (swapForY) {
            activeId = activeId - 1;
          } else {
            activeId = activeId + 1;
          }
        } else {
          extraBinArrays.push(binArrayAccountToSwap.publicKey);
          const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
            binArrayAccountToSwap.account.index,
          );

          if (swapForY) {
            activeId = lowerBinId - 1;
          } else {
            activeId = upperBinId + 1;
          }
        }
      }

      // save to binArraysForSwap result
      extraBinArrays.forEach((binArrayPubkey) => {
        binArraysForSwap.set(binArrayPubkey, true);
      });
    }

    const binArraysPubkey = Array.from(binArraysForSwap.keys());
    const transferFeeExcludedAmountOut = calculateTransferFeeExcludedAmount(
      totalOutAmount,
      outMint,
      this.clock.epoch,
    ).amount;

    const minOutAmount =
      (transferFeeExcludedAmountOut *
        BigInt(BASIS_POINT_MAX - Math.trunc(allowedSlippage))) /
      BigInt(BASIS_POINT_MAX);

    return {
      consumedInAmount: transferFeeIncludedInAmount,
      outAmount: transferFeeExcludedAmountOut,
      fee: feeAmount,
      protocolFee: protocolFeeAmount,
      minOutAmount,
      priceImpact,
      binArraysPubkey,
      endPrice,
      feeOnInput,
    };
  }

  public async swapExactOut({
    inToken,
    outToken,
    outAmount,
    maxInAmount,
    lbPair,
    user,
    binArraysPubkey,
  }: SwapExactOutParams): Promise<{ instructions: Instruction[] }> {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];
    const postInstructions: Array<Instruction> = [];

    const [inTokenProgram, outTokenProgram] =
      inToken === this.lbPair.tokenXMint
        ? [this.tokenX.owner, this.tokenY.owner]
        : [this.tokenY.owner, this.tokenX.owner];

    const [
      { ataPubKey: userTokenIn, ix: createInTokenAccountIx },
      { ataPubKey: userTokenOut, ix: createOutTokenAccountIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        inToken,
        user.address,
        inTokenProgram,
        user,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        outToken,
        user.address,
        outTokenProgram,
        user,
      ),
    ]);
    createInTokenAccountIx && preInstructions.push(createInTokenAccountIx);
    createOutTokenAccountIx && preInstructions.push(createOutTokenAccountIx);

    if (inToken === NATIVE_MINT && !this.opt?.skipSolWrappingOperation) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenIn, maxInAmount);

      preInstructions.push(...wrapSOLIx);

      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    if (outToken === NATIVE_MINT && !this.opt?.skipSolWrappingOperation) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(
        user.address,
        inToken === this.tokenX.publicKey ? "toPool" : "fromPool",
        inToken === this.tokenX.publicKey ? "fromPool" : "toPool",
      );

    const binArrays: AccountMeta[] = binArraysPubkey.map((pubkey) => {
      return {
        address: pubkey,
        role: AccountRole.WRITABLE,
      };
    });

    const swapIx = getSwapExactOut2Instruction(
      {
        lbPair,
        reserveX: this.lbPair.reserveX,
        reserveY: this.lbPair.reserveY,
        tokenXMint: this.lbPair.tokenXMint,
        tokenYMint: this.lbPair.tokenYMint,
        tokenXProgram: this.tokenX.owner,
        tokenYProgram: this.tokenY.owner,
        user,
        userTokenIn,
        userTokenOut,
        binArrayBitmapExtension: this.binArrayBitmapExtension
          ? this.binArrayBitmapExtension.publicKey
          : null,
        oracle: this.lbPair.oracle,
        hostFeeIn: null,
        memoProgram: MEMO_PROGRAM_ID,
        eventAuthority,
        program: this.programAddress,
        maxInAmount,
        outAmount,
        remainingAccountsInfo: { slices },
      },
      { programAddress: this.programAddress },
    );

    const instructions = [
      ...preInstructions,
      {
        ...swapIx,
        accounts: [...swapIx.accounts, ...transferHookAccounts, ...binArrays],
      },
      ...postInstructions,
    ];

    return { instructions };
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
  public async swapWithPriceImpact({
    inToken,
    outToken,
    inAmount,
    lbPair,
    user,
    priceImpact,
    binArraysPubkey,
  }: SwapWithPriceImpactParams): Promise<{
    instructions: Instruction[];
  }> {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];
    const postInstructions: Array<Instruction> = [];

    const [inTokenProgram, outTokenProgram] =
      inToken === this.lbPair.tokenXMint
        ? [this.tokenX.owner, this.tokenY.owner]
        : [this.tokenY.owner, this.tokenX.owner];

    const [
      { ataPubKey: userTokenIn, ix: createInTokenAccountIx },
      { ataPubKey: userTokenOut, ix: createOutTokenAccountIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        inToken,
        user.address,
        inTokenProgram,
        user,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        outToken,
        user.address,
        outTokenProgram,
        user,
      ),
    ]);
    createInTokenAccountIx && preInstructions.push(createInTokenAccountIx);
    createOutTokenAccountIx && preInstructions.push(createOutTokenAccountIx);

    if (inToken === NATIVE_MINT && !this.opt?.skipSolWrappingOperation) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenIn, inAmount);

      preInstructions.push(...wrapSOLIx);

      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    if (outToken === NATIVE_MINT && !this.opt?.skipSolWrappingOperation) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    // TODO: needs some refinement in case binArray not yet initialized
    const binArrays: AccountMeta[] = binArraysPubkey.map((pubkey) => {
      return {
        address: pubkey,
        role: AccountRole.WRITABLE,
      };
    });

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(
        user.address,
        inToken === this.tokenX.publicKey ? "toPool" : "fromPool",
        inToken === this.tokenX.publicKey ? "fromPool" : "toPool",
      );

    const swapIx = getSwapWithPriceImpact2Instruction(
      {
        lbPair,
        reserveX: this.lbPair.reserveX,
        reserveY: this.lbPair.reserveY,
        tokenXMint: this.lbPair.tokenXMint,
        tokenYMint: this.lbPair.tokenYMint,
        tokenXProgram: this.tokenX.owner,
        tokenYProgram: this.tokenY.owner,
        user,
        userTokenIn,
        userTokenOut,
        binArrayBitmapExtension: this.binArrayBitmapExtension
          ? this.binArrayBitmapExtension.publicKey
          : null,
        oracle: this.lbPair.oracle,
        hostFeeIn: null,
        memoProgram: MEMO_PROGRAM_ID,
        eventAuthority,
        program: this.programAddress,
        amountIn: inAmount,
        activeId: this.lbPair.activeId,
        maxPriceImpactBps: priceImpact,
        remainingAccountsInfo: { slices },
      },
      { programAddress: this.programAddress },
    );

    const instructions = [
      ...preInstructions,
      {
        ...swapIx,
        accounts: [...swapIx.accounts, ...transferHookAccounts, ...binArrays],
      },
      ...postInstructions,
    ];

    return { instructions };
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
  public async swap({
    inToken,
    outToken,
    inAmount,
    minOutAmount,
    lbPair,
    user,
    binArraysPubkey,
  }: SwapParams): Promise<{ instructions: Instruction[] }> {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];
    const postInstructions: Array<Instruction> = [];

    const [inTokenProgram, outTokenProgram] =
      inToken === this.lbPair.tokenXMint
        ? [this.tokenX.owner, this.tokenY.owner]
        : [this.tokenY.owner, this.tokenX.owner];

    const [
      { ataPubKey: userTokenIn, ix: createInTokenAccountIx },
      { ataPubKey: userTokenOut, ix: createOutTokenAccountIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        inToken,
        user.address,
        inTokenProgram,
        user,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        outToken,
        user.address,
        outTokenProgram,
        user,
      ),
    ]);
    createInTokenAccountIx && preInstructions.push(createInTokenAccountIx);
    createOutTokenAccountIx && preInstructions.push(createOutTokenAccountIx);

    if (inToken === NATIVE_MINT && !this.opt?.skipSolWrappingOperation) {
      const wrapSOLIx = wrapSOLInstruction(user, userTokenIn, inAmount);

      preInstructions.push(...wrapSOLIx);

      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    if (outToken === NATIVE_MINT && !this.opt?.skipSolWrappingOperation) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(user);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    // TODO: needs some refinement in case binArray not yet initialized
    const binArrays: AccountMeta[] = binArraysPubkey.map((pubkey) => {
      return {
        address: pubkey,
        role: AccountRole.WRITABLE,
      };
    });

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(
        user.address,
        inToken === this.tokenX.publicKey ? "toPool" : "fromPool",
        inToken === this.tokenX.publicKey ? "fromPool" : "toPool",
      );

    const swapIx = getSwap2Instruction(
      {
        lbPair,
        reserveX: this.lbPair.reserveX,
        reserveY: this.lbPair.reserveY,
        tokenXMint: this.lbPair.tokenXMint,
        tokenYMint: this.lbPair.tokenYMint,
        tokenXProgram: this.tokenX.owner,
        tokenYProgram: this.tokenY.owner,
        user,
        userTokenIn,
        userTokenOut,
        binArrayBitmapExtension: this.binArrayBitmapExtension
          ? this.binArrayBitmapExtension.publicKey
          : null,
        oracle: this.lbPair.oracle,
        hostFeeIn: null,
        memoProgram: MEMO_PROGRAM_ID,
        eventAuthority,
        program: this.programAddress,
        amountIn: inAmount,
        minAmountOut: minOutAmount,
        remainingAccountsInfo: { slices },
      },
      { programAddress: this.programAddress },
    );

    const instructions = [
      ...preInstructions,
      {
        ...swapIx,
        accounts: [...swapIx.accounts, ...transferHookAccounts, ...binArrays],
      },
      ...postInstructions,
    ];

    return { instructions };
  }

  /**
   * The claimLMReward function is used to claim rewards for a specific position owned by a specific owner.
   * @param
   *    - `owner`: The public key of the owner of the position.
   *    - `position`: The public key of the position account.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Claim LM reward transactions.
   */
  public async claimLMReward({
    owner,
    position,
  }: {
    owner: TransactionSigner;
    position: LbPosition;
  }): Promise<{ instructions: Instruction[] }[]> {
    if (isPositionNoReward(position.positionData)) {
      throw new Error("No LM reward to claim");
    }

    const claimTransactions = await this.createClaimBuildMethod({
      owner,
      position,
    });

    if (!claimTransactions.length) return;

    return claimTransactions.map((tx) => {
      return { instructions: tx.instructions };
    });
  }

  /**
   * The `claimAllLMRewards` function is used to claim all liquidity mining rewards for a given owner
   * and their positions.
   * @param
   *    - `owner`: The public key of the owner of the positions.
   *    - `positions`: An array of objects of type `PositionData` that represents the positions to claim rewards from.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim LM reward and fees transactions.
   */
  public async claimAllLMRewards({
    owner,
    positions,
  }: {
    owner: TransactionSigner;
    positions: LbPosition[];
  }): Promise<{ instructions: Instruction[] }[]> {
    if (
      positions.every((position) => isPositionNoReward(position.positionData))
    ) {
      throw new Error("No LM reward to claim");
    }

    const claimAllTxs = (
      await Promise.all(
        positions
          .filter(
            ({ positionData: { rewardOne, rewardTwo } }) =>
              rewardOne !== 0n || rewardTwo !== 0n,
          )
          .map(async (position, idx) => {
            return await this.createClaimBuildMethod({
              owner,
              position,
            });
          }),
      )
    ).flat();

    const chunkedClaimAllTx = chunks(claimAllTxs, MAX_CLAIM_ALL_ALLOWED);

    if (chunkedClaimAllTx.length === 0) return [];

    return chunkedClaimAllTx.map((txs) => {
      const ixs = txs.map((t) => t.instructions).flat();

      return { instructions: ixs };
    });
  }

  public async setActivationPoint(
    activationPoint: bigint,
    creator: TransactionSigner,
  ) {
    const setActivationPointIx = getSetActivationPointInstruction(
      {
        lbPair: this.pubkey,
        signer: creator,
        activationPoint,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [setActivationPointIx] };
  }

  public async setPairStatus(
    enabled: boolean,
    signer: TransactionSigner,
  ): Promise<{ instructions: Instruction[] }> {
    const pairStatus = enabled ? 0 : 1;
    const setPairStatusIx = getSetPairStatusInstruction(
      {
        lbPair: this.pubkey,
        operator: await deriveOperator(signer.address, this.programAddress),
        signer,
        status: pairStatus,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [setPairStatusIx] };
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
  public async claimSwapFee({
    owner,
    position,
  }: {
    owner: TransactionSigner;
    position: LbPosition;
  }): Promise<{ instructions: Instruction[] }[]> {
    if (isPositionNoFee(position.positionData)) {
      throw new Error("No fee to claim");
    }

    const claimFeeTxs = await this.createClaimSwapFeeMethod({
      owner,
      position,
    });

    return claimFeeTxs.map((tx) => {
      return { instructions: tx.instructions };
    });
  }

  /**
   * The `claimAllSwapFee` function to claim swap fees for multiple positions owned by a specific owner.
   * Each position takes at least one claim, and a wide one takes several. A Token 2022 mint with a transfer fee charges it on each one, so when the fee has a maximum, several claims can cost more than one.
   * @param
   *    - `owner`: The public key of the owner of the positions.
   *    - `positions`: An array of objects of type `PositionData` that represents the positions to claim swap fees from.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim swap fee transactions.
   */
  public async claimAllSwapFee({
    owner,
    positions,
  }: {
    owner: TransactionSigner;
    positions: LbPosition[];
  }): Promise<{ instructions: Instruction[] }[]> {
    if (positions.every((position) => isPositionNoFee(position.positionData))) {
      throw new Error("No fee to claim");
    }

    const claimAllTxs = (
      await Promise.all(
        positions
          .filter(
            ({ positionData: { feeX, feeY } }) => feeX !== 0n || feeY !== 0n,
          )
          .map(async (position) => {
            return await this.createClaimSwapFeeMethod({
              owner,
              position,
            });
          }),
      )
    ).flat();

    const chunkedClaimAllTx = chunks(claimAllTxs, MAX_CLAIM_ALL_ALLOWED);

    if (chunkedClaimAllTx.length === 0) return [];

    return chunkedClaimAllTx.map((tx) => {
      const ixs = tx.map((t) => t.instructions).flat();

      return { instructions: ixs };
    });
  }

  /**
   * The function `claimAllRewardsByPosition` allows a user to claim all rewards for a specific
   * position.
   * @param
   *    - `owner`: The public key of the owner of the position.
   *    - `position`: The public key of the position account.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim reward transactions.
   */
  public async claimAllRewardsByPosition({
    owner,
    position,
  }: {
    owner: TransactionSigner;
    position: LbPosition;
  }): Promise<{ instructions: Instruction[] }[]> {
    if (
      isPositionNoFee(position.positionData) &&
      isPositionNoReward(position.positionData)
    ) {
      throw new Error("No fee/reward to claim");
    }

    const claimAllSwapFeeTxs = await this.createClaimSwapFeeMethod({
      owner,
      position,
    });

    const claimAllLMTxs = await this.createClaimBuildMethod({
      owner,
      position,
    });

    const claimAllTxs = chunks(
      [...claimAllSwapFeeTxs, ...claimAllLMTxs],
      MAX_CLAIM_ALL_ALLOWED,
    );

    return claimAllTxs.map((txs) => {
      const instructions = txs.flatMap((tx) => tx.instructions);

      return { instructions };
    });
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
  public async seedLiquidity(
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
    shouldSeedPositionOwner: boolean = false,
    throwOnBinBelowMinimumLiquidity: boolean = false,
  ): Promise<SeedLiquidityResponse> {
    let tokenOwnerProveAssociatedTokenAccountLamports = 0n;
    let totalPositionCount = 0n;
    let totalPositionLamports = 0n;
    let totalBinArraysCount = 0n;
    let totalBinArraysLamports = 0n;
    let binArrayBitmapLamports = 0n;

    const toLamportMultiplier = new Decimal(
      10 ** (this.tokenY.mint.data.decimals - this.tokenX.mint.data.decimals),
    );

    const minPricePerLamport = new Decimal(minPrice).mul(toLamportMultiplier);
    const maxPricePerLamport = new Decimal(maxPrice).mul(toLamportMultiplier);

    const minBinId = DLMM.getBinIdFromPrice(
      minPricePerLamport,
      this.lbPair.binStep,
      false,
    );

    const maxBinId = DLMM.getBinIdFromPrice(
      maxPricePerLamport,
      this.lbPair.binStep,
      true,
    );

    if (minBinId < this.lbPair.activeId) {
      throw new Error("minPrice < current pair price");
    }

    if (minBinId >= maxBinId) {
      throw new Error("Price range too small");
    }

    // Generate amount for each bin
    const k = 1.0 / curvature;

    const binDepositAmount = generateAmountForBinRange(
      seedAmount,
      this.lbPair.binStep,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
      minBinId,
      maxBinId,
      k,
    );

    const decompressMultiplier = findOptimumDecompressMultiplier(
      binDepositAmount,
      this.tokenX.mint.data.decimals,
    );

    let { compressedBinAmount, compressionLoss } = compressBinAmount(
      binDepositAmount,
      decompressMultiplier,
    );

    // Distribute loss after compression back to bins based on bin ratio with total deposited amount
    let {
      newCompressedBinAmount: compressedBinDepositAmount,
      loss: finalLoss,
    } = distributeAmountToCompressedBinsByRatio(
      compressedBinAmount,
      compressionLoss,
      decompressMultiplier,
      BigInt(2 ** 32 - 1), // u32
    );

    // The program rejects a bin deposit below the minimum liquidity. Unless told to throw, it joins the leftover in the last bin
    for (const [binId, compressed] of compressedBinDepositAmount) {
      const amount = compressed * decompressMultiplier;
      if (
        amount * getQPriceFromId(binId, this.lbPair.binStep) <
        MINIMUM_LIQUIDITY
      ) {
        if (throwOnBinBelowMinimumLiquidity) {
          throw new Error(
            `Deposit of bin ${binId} is below the minimum liquidity`,
          );
        }
        finalLoss = finalLoss + amount;
        compressedBinDepositAmount.set(binId, 0n);
      }
    }

    const lastBinId = maxBinId - 1;
    const lastBinAmount =
      compressedBinDepositAmount.get(lastBinId) * decompressMultiplier +
      finalLoss;

    if (
      finalLoss !== 0n &&
      lastBinAmount * getQPriceFromId(lastBinId, this.lbPair.binStep) <
        MINIMUM_LIQUIDITY
    ) {
      throw new Error(
        "The amount left for the last bin is below the minimum liquidity",
      );
    }

    // This amount will be deposited to the last bin without compression
    const positionCount = getPositionCount(minBinId, maxBinId - 1);

    const [seederTokenX] = await findAssociatedTokenPda({
      mint: this.lbPair.tokenXMint,
      owner: operator.address,
      tokenProgram: this.tokenX.owner,
    });

    const [seederTokenY] = await findAssociatedTokenPda({
      mint: this.lbPair.tokenYMint,
      owner: operator.address,
      tokenProgram: this.tokenY.owner,
    });

    const [ownerTokenX] = await findAssociatedTokenPda({
      mint: this.lbPair.tokenXMint,
      owner,
      tokenProgram: this.tokenX.owner,
    });

    const [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
      this.pubkey,
      this.programAddress,
    );

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const sendPositionOwnerTokenProveIxs: Instruction[] = [];
    const initializeBinArraysAndPositionIxs: Instruction[][] = [];
    const addLiquidityIxs: Instruction[][] = [];
    const appendedInitBinArrayIx = new Set<Address>();
    let appendedInitBinArrayBitmap = false;

    if (shouldSeedPositionOwner) {
      const [positionOwnerTokenX] = await chunkedGetMultipleAccountInfos(
        this.rpc,
        [ownerTokenX],
      );

      let requireTokenProve = false;

      if (positionOwnerTokenX.exists) {
        const ownerTokenXState = decodeToken(positionOwnerTokenX).data;

        requireTokenProve = ownerTokenXState.amount == 0n;
      } else {
        requireTokenProve = true;
      }

      if (requireTokenProve) {
        if (!positionOwnerTokenX.exists) {
          tokenOwnerProveAssociatedTokenAccountLamports =
            tokenOwnerProveAssociatedTokenAccountLamports +
            TOKEN_ACCOUNT_FEE_BN;
        }

        const initPositionOwnerTokenX =
          getCreateAssociatedTokenIdempotentInstruction({
            payer,
            ata: ownerTokenX,
            owner,
            mint: this.lbPair.tokenXMint,
            tokenProgram: this.tokenX.owner,
          });

        const proveAmount = calculateTransferFeeIncludedAmount(
          1n,
          this.tokenX.mint,
          this.clock.epoch,
        ).amount;

        sendPositionOwnerTokenProveIxs.push(initPositionOwnerTokenX);

        const transferIx = getTransferCheckedInstruction(
          {
            source: seederTokenX,
            mint: this.lbPair.tokenXMint,
            destination: ownerTokenX,
            authority: operator,
            amount: proveAmount,
            decimals: this.tokenX.mint.data.decimals,
          },
          { programAddress: this.tokenX.owner },
        );
        const proveTransferHookAccounts = await resolveTransferHook(
          this.rpc,
          this.tokenX.mint,
          {
            source: seederTokenX,
            destination: ownerTokenX,
            authority: operator.address,
            recipient: owner,
          },
        );
        sendPositionOwnerTokenProveIxs.push({
          ...transferIx,
          accounts: [...transferIx.accounts, ...proveTransferHookAccounts],
        });
      }
    }

    const transferHookAccountMetas = await this.resolveTransferHook(
      this.tokenX,
      "toPool",
      operator.address,
    );
    const slices: RemainingAccountsInfoSlice[] = [
      {
        accountsType: {
          __kind: "TransferHookX",
        },
        length: transferHookAccountMetas.length,
      },
    ];

    for (let i = 0; i < positionCount; i++) {
      const lowerBinId = minBinId + Number(DEFAULT_BIN_PER_POSITION) * i;
      const upperBinId = lowerBinId + Number(DEFAULT_BIN_PER_POSITION) - 1;

      const binArrayAccountMetas = await getBinArrayAccountMetasCoverage(
        lowerBinId,
        upperBinId,
        this.pubkey,
        this.programAddress,
      );

      const binArrayIndexes = getBinArrayIndexesCoverage(
        lowerBinId,
        upperBinId,
      );

      const [positionPda, _bump] = await derivePosition(
        this.pubkey,
        base.address,
        lowerBinId,
        Number(DEFAULT_BIN_PER_POSITION),
        this.programAddress,
      );

      const accounts = await chunkedGetMultipleAccountInfos(this.rpc, [
        ...binArrayAccountMetas.map((acc) => acc.address),
        positionPda,
      ]);

      let instructions: Instruction[] = [];

      const binArrayAccounts = accounts.splice(0, binArrayAccountMetas.length);

      for (let i = 0; i < binArrayAccountMetas.length; i++) {
        const account = binArrayAccounts[i];
        const pubkey = binArrayAccountMetas[i].address;
        const index = binArrayIndexes[i];

        if (!account.exists && !appendedInitBinArrayIx.has(pubkey)) {
          totalBinArraysCount = totalBinArraysCount + 1n;
          totalBinArraysLamports = totalBinArraysLamports + BIN_ARRAY_FEE_BN;

          instructions.push(
            getInitializeBinArrayInstruction(
              {
                lbPair: this.pubkey,
                binArray: pubkey,
                funder: payer,
                index,
              },
              { programAddress: this.programAddress },
            ),
          );
          appendedInitBinArrayIx.add(pubkey);
        }
      }

      const positionAccount = accounts.pop();
      if (!positionAccount.exists) {
        totalPositionCount = totalPositionCount + 1n;
        totalPositionLamports = totalPositionLamports + POSITION_FEE_BN;

        instructions.push(
          getInitializePositionByOperatorInstruction(
            {
              lbPair: this.pubkey,
              position: positionPda,
              base,
              owner,
              operator,
              operatorTokenX: seederTokenX,
              ownerTokenX,
              payer,
              eventAuthority,
              program: this.programAddress,
              lowerBinId,
              width: Number(DEFAULT_BIN_PER_POSITION),
              feeOwner,
              lockReleasePoint,
            },
            { programAddress: this.programAddress },
          ),
        );
      }

      // Initialize bin arrays and initialize position account in 1 tx
      if (instructions.length > 0) {
        initializeBinArraysAndPositionIxs.push(instructions);
        instructions = [];
      }

      const positionDeposited =
        positionAccount.exists &&
        decodePositionV2(positionAccount).data.liquidityShares.reduce(
          (total, cur) => total + cur,
          0n,
        ) > 0n;

      if (!positionDeposited) {
        let overflowDefaultBinArrayBitmap = false;
        for (const binArrayIndex of binArrayIndexes) {
          if (isOverflowDefaultBinArrayBitmap(binArrayIndex)) {
            if (!this.binArrayBitmapExtension && !appendedInitBinArrayBitmap) {
              initializeBinArraysAndPositionIxs.push([
                getInitializeBinArrayBitmapExtensionInstruction(
                  {
                    binArrayBitmapExtension,
                    funder: payer,
                    lbPair: this.pubkey,
                  },
                  { programAddress: this.programAddress },
                ),
              ]);

              appendedInitBinArrayBitmap = true;
              binArrayBitmapLamports =
                binArrayBitmapLamports + BIN_ARRAY_BITMAP_FEE_BN;
            }

            overflowDefaultBinArrayBitmap = true;
          }
        }

        const cappedUpperBinId = Math.min(upperBinId, maxBinId - 1);

        const bins: CompressedBinDepositAmounts = [];

        for (let i = lowerBinId; i <= cappedUpperBinId; i++) {
          const amount = compressedBinDepositAmount.get(i);
          if (amount !== 0n) {
            bins.push({
              binId: i,
              amount: Number(amount),
            });
          }
        }

        if (bins.length > 0) {
          const addLiquidityOneSidePreciseIx =
            getAddLiquidityOneSidePrecise2Instruction(
              {
                position: positionPda,
                lbPair: this.pubkey,
                binArrayBitmapExtension: overflowDefaultBinArrayBitmap
                  ? binArrayBitmapExtension
                  : null,
                userToken: seederTokenX,
                reserve: this.lbPair.reserveX,
                tokenMint: this.lbPair.tokenXMint,
                sender: operator,
                tokenProgram: this.tokenX.owner,
                eventAuthority,
                program: this.programAddress,
                liquidityParameter: {
                  bins,
                  decompressMultiplier,
                  maxAmount: U64_MAX,
                },
                remainingAccountsInfo: {
                  slices,
                },
              },
              { programAddress: this.programAddress },
            );

          instructions.push({
            ...addLiquidityOneSidePreciseIx,
            accounts: [
              ...addLiquidityOneSidePreciseIx.accounts,
              ...transferHookAccountMetas,
              ...(await getBinArrayAccountMetasCoverage(
                bins[0].binId,
                bins[bins.length - 1].binId,
                this.pubkey,
                this.programAddress,
              )),
            ],
          });
        }

        // Last position
        if (i + 1 >= positionCount && finalLoss !== 0n) {
          const { ix: createSeederTokenYIx } = await getOrCreateATAInstruction(
            this.rpc,
            this.tokenY.publicKey,
            operator.address,
            this.tokenY.owner,
            payer,
          );
          createSeederTokenYIx &&
            initializeBinArraysAndPositionIxs.push([createSeederTokenYIx]);

          const finalLossIncludesTransferFee =
            calculateTransferFeeIncludedAmount(
              finalLoss,
              this.tokenX.mint,
              this.clock.epoch,
            ).amount;

          const { slices, accounts: transferHookAccounts } =
            await this.getTransferHookAccounts(
              operator.address,
              "toPool",
              "toPool",
            );
          const addLiquidityIx = getAddLiquidity2Instruction(
            {
              position: positionPda,
              lbPair: this.pubkey,
              binArrayBitmapExtension: overflowDefaultBinArrayBitmap
                ? binArrayBitmapExtension
                : null,
              userTokenX: seederTokenX,
              userTokenY: seederTokenY,
              reserveX: this.lbPair.reserveX,
              reserveY: this.lbPair.reserveY,
              tokenXMint: this.lbPair.tokenXMint,
              tokenYMint: this.lbPair.tokenYMint,
              tokenXProgram: this.tokenX.owner,
              tokenYProgram: this.tokenY.owner,
              sender: operator,
              eventAuthority,
              program: this.programAddress,
              liquidityParameter: {
                amountX: finalLossIncludesTransferFee,
                amountY: 0n,
                binLiquidityDist: [
                  {
                    binId: cappedUpperBinId,
                    distributionX: BASIS_POINT_MAX,
                    distributionY: BASIS_POINT_MAX,
                  },
                ],
              },
              remainingAccountsInfo: {
                slices,
              },
            },
            { programAddress: this.programAddress },
          );

          instructions.push({
            ...addLiquidityIx,
            accounts: [
              ...addLiquidityIx.accounts,
              ...transferHookAccounts,
              ...(await getBinArrayAccountMetasCoverage(
                cappedUpperBinId,
                cappedUpperBinId,
                this.pubkey,
                this.programAddress,
              )),
            ],
          });
        }

        if (instructions.length > 0) {
          addLiquidityIxs.push(instructions);
        }
      }
    }

    return {
      sendPositionOwnerTokenProveIxs,
      initializeBinArraysAndPositionIxs,
      addLiquidityIxs,
      costBreakdown: {
        tokenOwnerProveAssociatedTokenAccountLamports,
        totalBinArraysCount,
        totalBinArraysLamports,
        totalPositionCount,
        totalPositionLamports,
        binArrayBitmapLamports,
      },
    };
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
  public async seedLiquiditySingleBin(
    payer: TransactionSigner,
    base: TransactionSigner,
    seedAmount: bigint,
    price: number,
    roundingUp: boolean,
    positionOwner: Address,
    feeOwner: Address,
    operator: TransactionSigner,
    lockReleasePoint: bigint,
    shouldSeedPositionOwner: boolean = false,
  ): Promise<SeedLiquiditySingleBinResponse> {
    let tokenOwnerProveAssociatedTokenAccountLamports = 0n;
    let totalPositionCount = 0n;
    let totalPositionLamports = 0n;
    let totalBinArraysCount = 0n;
    let totalBinArraysLamports = 0n;
    let binArrayBitmapLamports = 0n;

    const pricePerLamport = DLMM.getPricePerLamport(
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
      price,
    );
    const binId = DLMM.getBinIdFromPrice(
      pricePerLamport,
      this.lbPair.binStep,
      !roundingUp,
    );

    const [positionPda] = await derivePosition(
      this.pubkey,
      base.address,
      binId,
      1,
      this.programAddress,
    );

    const binArrayIndex = binIdToBinArrayIndex(binId);
    const [binArrayKey] = await deriveBinArray(
      this.pubkey,
      binArrayIndex,
      this.programAddress,
    );

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];

    const [
      { ataPubKey: userTokenX, ix: createPayerTokenXIx },
      { ataPubKey: userTokenY, ix: createPayerTokenYIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenX.publicKey,
        operator.address,
        this.tokenX.owner,
        payer,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenY.publicKey,
        operator.address,
        this.tokenY.owner,
        payer,
      ),
    ]);

    // create userTokenX and userTokenY accounts
    createPayerTokenXIx && preInstructions.push(createPayerTokenXIx);
    createPayerTokenYIx && preInstructions.push(createPayerTokenYIx);

    let [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
      this.pubkey,
      this.programAddress,
    );

    const [binArrayAccount, positionAccount, bitmapExtensionAccount] =
      await chunkedGetMultipleAccountInfos(this.rpc, [
        binArrayKey,
        positionPda,
        binArrayBitmapExtension,
      ]);

    if (isOverflowDefaultBinArrayBitmap(binArrayIndex)) {
      if (!bitmapExtensionAccount.exists) {
        preInstructions.push(
          getInitializeBinArrayBitmapExtensionInstruction(
            {
              binArrayBitmapExtension,
              funder: payer,
              lbPair: this.pubkey,
            },
            { programAddress: this.programAddress },
          ),
        );

        binArrayBitmapLamports =
          binArrayBitmapLamports + BIN_ARRAY_BITMAP_FEE_BN;
      }
    } else {
      binArrayBitmapExtension = null;
    }

    const [operatorTokenX] = await findAssociatedTokenPda({
      mint: this.lbPair.tokenXMint,
      owner: operator.address,
      tokenProgram: this.tokenX.owner,
    });
    const [positionOwnerTokenX] = await findAssociatedTokenPda({
      mint: this.lbPair.tokenXMint,
      owner: positionOwner,
      tokenProgram: this.tokenX.owner,
    });

    if (shouldSeedPositionOwner) {
      const proveTransferHookAccounts = await resolveTransferHook(
        this.rpc,
        this.tokenX.mint,
        {
          source: operatorTokenX,
          destination: positionOwnerTokenX,
          authority: operator.address,
          recipient: positionOwner,
        },
      );
      const [positionOwnerTokenXAccount] = await chunkedGetMultipleAccountInfos(
        this.rpc,
        [positionOwnerTokenX],
      );

      const proveAmount = calculateTransferFeeIncludedAmount(
        1n,
        this.tokenX.mint,
        this.clock.epoch,
      ).amount;

      if (positionOwnerTokenXAccount.exists) {
        const account = decodeToken(positionOwnerTokenXAccount).data;

        if (account.amount == BigInt(0)) {
          // send 1 lamport to position owner token X to prove ownership
          const transferIx = getTransferCheckedInstruction(
            {
              source: operatorTokenX,
              mint: this.lbPair.tokenXMint,
              destination: positionOwnerTokenX,
              authority: operator,
              amount: proveAmount,
              decimals: this.tokenX.mint.data.decimals,
            },
            { programAddress: this.tokenX.owner },
          );
          preInstructions.push({
            ...transferIx,
            accounts: [...transferIx.accounts, ...proveTransferHookAccounts],
          });
        }
      } else {
        const createPositionOwnerTokenXIx =
          getCreateAssociatedTokenIdempotentInstruction({
            payer,
            ata: positionOwnerTokenX,
            owner: positionOwner,
            mint: this.lbPair.tokenXMint,
            tokenProgram: this.tokenX.owner,
          });
        preInstructions.push(createPositionOwnerTokenXIx);

        // send 1 lamport to position owner token X to prove ownership
        const transferIx = getTransferCheckedInstruction(
          {
            source: operatorTokenX,
            mint: this.lbPair.tokenXMint,
            destination: positionOwnerTokenX,
            authority: operator,
            amount: proveAmount,
            decimals: this.tokenX.mint.data.decimals,
          },
          { programAddress: this.tokenX.owner },
        );
        preInstructions.push({
          ...transferIx,
          accounts: [...transferIx.accounts, ...proveTransferHookAccounts],
        });

        tokenOwnerProveAssociatedTokenAccountLamports =
          tokenOwnerProveAssociatedTokenAccountLamports + TOKEN_ACCOUNT_FEE_BN;
      }
    }

    if (!binArrayAccount.exists) {
      preInstructions.push(
        getInitializeBinArrayInstruction(
          {
            binArray: binArrayKey,
            funder: payer,
            lbPair: this.pubkey,
            index: binArrayIndex,
          },
          { programAddress: this.programAddress },
        ),
      );

      totalBinArraysCount = totalBinArraysCount + 1n;
      totalBinArraysLamports = totalBinArraysLamports + BIN_ARRAY_FEE_BN;
    }

    if (!positionAccount.exists) {
      preInstructions.push(
        getInitializePositionByOperatorInstruction(
          {
            payer,
            base,
            position: positionPda,
            lbPair: this.pubkey,
            owner: positionOwner,
            operator,
            operatorTokenX,
            ownerTokenX: positionOwnerTokenX,
            eventAuthority,
            program: this.programAddress,
            lowerBinId: binId,
            width: 1,
            feeOwner,
            lockReleasePoint,
          },
          { programAddress: this.programAddress },
        ),
      );

      totalPositionCount = totalPositionCount + 1n;
      totalPositionLamports = totalPositionLamports + POSITION_FEE_BN;
    }

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(operator.address, "toPool", "toPool");

    const binLiquidityDist: BinLiquidityDistribution = {
      binId,
      distributionX: BASIS_POINT_MAX,
      distributionY: BASIS_POINT_MAX,
    };

    const seedAmountIncludeTransferFee = calculateTransferFeeIncludedAmount(
      seedAmount,
      this.tokenX.mint,
      this.clock.epoch,
    ).amount;

    const addLiquidityParams: LiquidityParameter = {
      amountX: seedAmountIncludeTransferFee,
      amountY: 0n,
      binLiquidityDist: [binLiquidityDist],
    };

    const addLiquidityIx = getAddLiquidity2Instruction(
      {
        position: positionPda,
        lbPair: this.pubkey,
        binArrayBitmapExtension,
        userTokenX,
        userTokenY,
        reserveX: this.lbPair.reserveX,
        reserveY: this.lbPair.reserveY,
        tokenXMint: this.lbPair.tokenXMint,
        tokenYMint: this.lbPair.tokenYMint,
        sender: operator,
        tokenXProgram: this.tokenX.owner,
        tokenYProgram: this.tokenY.owner,
        eventAuthority,
        program: this.programAddress,
        liquidityParameter: addLiquidityParams,
        remainingAccountsInfo: {
          slices,
        },
      },
      { programAddress: this.programAddress },
    );

    const depositLiquidityIx = {
      ...addLiquidityIx,
      accounts: [
        ...addLiquidityIx.accounts,
        ...transferHookAccounts,
        {
          address: binArrayKey,
          role: AccountRole.WRITABLE,
        },
      ],
    };

    const instructions = [...preInstructions, depositLiquidityIx];
    return {
      instructions,
      costBreakdown: {
        tokenOwnerProveAssociatedTokenAccountLamports,
        totalBinArraysCount,
        totalBinArraysLamports,
        totalPositionCount,
        totalPositionLamports,
        binArrayBitmapLamports,
      },
    };
  }

  /**
   * Initializes bin arrays for the given bin array indexes if it wasn't initialized.
   *
   * @param {bigint[]} binArrayIndexes - An array of bin array indexes to initialize.
   * @param {TransactionSigner} funder - The signer of the funder.
   * @return {Promise<Instruction[]>} An array of instructions to initialize the bin arrays.
   */
  public async initializeBinArrays(
    binArrayIndexes: bigint[],
    funder: TransactionSigner,
  ) {
    const ixs: Instruction[] = [];

    for (const idx of binArrayIndexes) {
      const [binArray] = await deriveBinArray(
        this.pubkey,
        idx,
        this.programAddress,
      );

      const [binArrayAccount] = await chunkedGetMultipleAccountInfos(this.rpc, [
        binArray,
      ]);

      if (!binArrayAccount.exists) {
        const initBinArrayIx = getInitializeBinArrayInstruction(
          {
            binArray,
            funder,
            lbPair: this.pubkey,
            index: idx,
          },
          { programAddress: this.programAddress },
        );
        ixs.push(initBinArrayIx);
      }
    }

    return ixs;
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
  public async initializePositionByOperator({
    lowerBinId,
    positionWidth,
    owner,
    feeOwner,
    base,
    operator,
    payer,
    lockReleasePoint,
  }: {
    lowerBinId: number;
    positionWidth: number;
    owner: Address;
    feeOwner: Address;
    operator: TransactionSigner;
    payer: TransactionSigner;
    base: TransactionSigner;
    lockReleasePoint: bigint;
  }): Promise<{ instructions: Instruction[] }> {
    const [positionPda, _bump] = await derivePosition(
      this.pubkey,
      base.address,
      lowerBinId,
      positionWidth,
      this.programAddress,
    );

    const [operatorTokenX] = await findAssociatedTokenPda({
      mint: this.lbPair.tokenXMint,
      owner: operator.address,
      tokenProgram: this.tokenX.owner,
    });

    const [ownerTokenX] = await findAssociatedTokenPda({
      mint: this.lbPair.tokenXMint,
      owner,
      tokenProgram: this.tokenX.owner,
    });

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const initializePositionByOperatorIx =
      getInitializePositionByOperatorInstruction(
        {
          lbPair: this.pubkey,
          position: positionPda,
          base,
          operator,
          owner,
          ownerTokenX,
          operatorTokenX,
          payer,
          eventAuthority,
          program: this.programAddress,
          lowerBinId,
          width: positionWidth,
          feeOwner,
          lockReleasePoint,
        },
        { programAddress: this.programAddress },
      );

    return { instructions: [initializePositionByOperatorIx] };
  }

  /**
   * The `claimAllRewards` function to claim swap fees and LM rewards for multiple positions owned by a specific owner.
   * @param
   *    - `owner`: The signer of the owner of the positions.
   *    - `positions`: An array of objects of type `PositionData` that represents the positions to claim swap fees and LM rewards from.
   * @returns {Promise<{ instructions: Instruction[] }[]>} Array of claim swap fee and LM reward instructions.
   */
  public async claimAllRewards({
    owner,
    positions,
  }: {
    owner: TransactionSigner;
    positions: LbPosition[];
  }): Promise<{ instructions: Instruction[] }[]> {
    // Filter only position with fees and/or rewards
    positions = positions.filter(
      ({ positionData: { feeX, feeY, rewardOne, rewardTwo } }) =>
        feeX !== 0n || feeY !== 0n || rewardOne !== 0n || rewardTwo !== 0n,
    );

    const claimAllSwapFeeTxs = (
      await Promise.all(
        positions.map(async (position) => {
          return await this.createClaimSwapFeeMethod({
            owner,
            position,
          });
        }),
      )
    ).flat();

    const claimAllLMTxs = (
      await Promise.all(
        positions.map(async (position) => {
          return await this.createClaimBuildMethod({
            owner,
            position,
          });
        }),
      )
    ).flat();

    const transactions = chunks(
      [...claimAllSwapFeeTxs, ...claimAllLMTxs],
      MAX_CLAIM_ALL_ALLOWED,
    );

    return transactions.map((txs) => {
      const instructions = txs.flatMap((i) => i.instructions);

      return { instructions };
    });
  }

  /**
   * The `canSyncWithMarketPrice` function checks whether `syncWithMarketPrice` would be accepted for the given active bin.
   * @param
   *    - `marketPrice`: The market price to sync with.
   *    - `activeBinId`: The active bin id of the pair.
   * @returns {Promise<boolean>} True when there is no liquidity between the active bin and the market price bin.
   */
  public async canSyncWithMarketPrice(
    marketPrice: number,
    activeBinId: number,
  ): Promise<boolean> {
    const marketPriceBinId = this.getBinIdFromPrice(
      Number(
        DLMM.getPricePerLamport(
          this.tokenX.mint.data.decimals,
          this.tokenY.mint.data.decimals,
          marketPrice,
        ),
      ),
      false,
    );

    if (marketPriceBinId === activeBinId) return true;

    const { minBinId, maxBinId } = this.lbPair.parameters;
    if (marketPriceBinId < minBinId || marketPriceBinId > maxBinId) {
      return false;
    }

    const bitmapExtension = this.binArrayBitmapExtension?.account ?? null;
    const hasLiquidityBit = (binArrayIndex: bigint) =>
      findNextBinArrayIndexWithLiquidity(
        false,
        getBinArrayLowerUpperBinId(binArrayIndex)[0],
        this.lbPair,
        bitmapExtension,
      ) === binArrayIndex;

    const supportLimitOrder = isSupportLimitOrder(this.lbPair);
    const isZeroLiquidityInRange = (
      binArray: BinArray,
      fromBinId: number,
      toBinId: number,
    ) => {
      const [lowerBinId, upperBinId] = getBinArrayLowerUpperBinId(
        binArray.index,
      );
      const startBinId =
        fromBinId > toBinId ? Math.max(toBinId, lowerBinId) : fromBinId;
      const endBinId =
        fromBinId > toBinId ? fromBinId : Math.min(toBinId, upperBinId);

      for (let binId = startBinId; binId <= endBinId; binId++) {
        const bin = binArray.bins[binId - lowerBinId];
        if (
          bin.liquiditySupply !== 0n ||
          (supportLimitOrder &&
            (bin.openOrderAmount !== 0n ||
              bin.processedOrderRemainingAmount !== 0n))
        ) {
          return false;
        }
      }
      return true;
    };

    const fromBinArrayIndex = binIdToBinArrayIndex(activeBinId);
    const toBinArrayIndex = binIdToBinArrayIndex(marketPriceBinId);

    const binArrayIndexesToCheck = [fromBinArrayIndex, toBinArrayIndex].filter(
      (index, i, indexes) =>
        indexes.indexOf(index) === i && hasLiquidityBit(index),
    );
    const binArrayPubkeys = await Promise.all(
      binArrayIndexesToCheck.map(
        async (index) =>
          (await deriveBinArray(this.pubkey, index, this.programAddress))[0],
      ),
    );
    const binArrayAccounts = binArrayPubkeys.length
      ? await chunkedGetMultipleAccountInfos(this.rpc, binArrayPubkeys)
      : [];

    for (const [i, index] of binArrayIndexesToCheck.entries()) {
      const account = binArrayAccounts[i];
      if (!account?.exists) return false;
      if (
        !isZeroLiquidityInRange(
          decodeBinArray(account).data,
          index === fromBinArrayIndex ? activeBinId : marketPriceBinId,
          index === fromBinArrayIndex ? marketPriceBinId : activeBinId,
        )
      ) {
        return false;
      }
    }

    const [startBinArrayIndex, endBinArrayIndex] =
      marketPriceBinId > activeBinId
        ? [fromBinArrayIndex + 1n, toBinArrayIndex - 1n]
        : [toBinArrayIndex + 1n, fromBinArrayIndex - 1n];

    if (startBinArrayIndex <= endBinArrayIndex) {
      const nextBinArrayIndex = findNextBinArrayIndexWithLiquidity(
        false,
        getBinArrayLowerUpperBinId(startBinArrayIndex)[0],
        this.lbPair,
        bitmapExtension,
      );
      if (nextBinArrayIndex !== null && nextBinArrayIndex <= endBinArrayIndex) {
        return false;
      }
    }

    return true;
  }

  /**
   * The `syncWithMarketPrice` function is used to sync the liquidity pool with the market price.
   * @param
   *    - `marketPrice`: The market price to sync with.
   *    - `owner`: The signer of the owner of the liquidity pool.
   * @returns {Promise<{ instructions: Instruction[] }>}
   */
  public async syncWithMarketPrice(
    marketPrice: number,
    owner: TransactionSigner,
  ) {
    const marketPriceBinId = this.getBinIdFromPrice(
      Number(
        DLMM.getPricePerLamport(
          this.tokenX.mint.data.decimals,
          this.tokenY.mint.data.decimals,
          marketPrice,
        ),
      ),
      false,
    );
    const activeBin = await this.getActiveBin();
    const activeBinId = activeBin.binId;

    const fromBinArrayIndex = binIdToBinArrayIndex(activeBinId);
    const toBinArrayIndex = binIdToBinArrayIndex(marketPriceBinId);

    const binArrayBitMapExtensionPubkey =
      isOverflowDefaultBinArrayBitmap(fromBinArrayIndex) ||
      isOverflowDefaultBinArrayBitmap(toBinArrayIndex)
        ? (
            await deriveBinArrayBitmapExtension(
              this.pubkey,
              this.programAddress,
            )
          )[0]
        : null;

    const [fromBinArrayPubkey] = await deriveBinArray(
      this.pubkey,
      fromBinArrayIndex,
      this.programAddress,
    );
    const [toBinArrayPubkey] = await deriveBinArray(
      this.pubkey,
      toBinArrayIndex,
      this.programAddress,
    );

    const accountsToFetch: Address[] = [
      ...(binArrayBitMapExtensionPubkey ? [binArrayBitMapExtensionPubkey] : []),
      fromBinArrayPubkey,
      ...(toBinArrayIndex !== fromBinArrayIndex ? [toBinArrayPubkey] : []),
    ];

    const fetchedAccounts = await chunkedGetMultipleAccountInfos(
      this.rpc,
      accountsToFetch,
    );
    const accountExists = (address: Address) =>
      fetchedAccounts[accountsToFetch.indexOf(address)]?.exists === true;

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];
    if (
      binArrayBitMapExtensionPubkey &&
      !accountExists(binArrayBitMapExtensionPubkey)
    ) {
      preInstructions.push(
        getInitializeBinArrayBitmapExtensionInstruction(
          {
            binArrayBitmapExtension: binArrayBitMapExtensionPubkey,
            funder: owner,
            lbPair: this.pubkey,
          },
          { programAddress: this.programAddress },
        ),
      );
    }

    const syncWithMarketPriceIx = getGoToABinInstruction(
      {
        lbPair: this.pubkey,
        binArrayBitmapExtension: binArrayBitMapExtensionPubkey,
        fromBinArray: accountExists(fromBinArrayPubkey)
          ? fromBinArrayPubkey
          : null,
        toBinArray:
          toBinArrayIndex !== fromBinArrayIndex &&
          accountExists(toBinArrayPubkey)
            ? toBinArrayPubkey
            : null,
        eventAuthority,
        program: this.programAddress,
        binId: marketPriceBinId,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [...preInstructions, syncWithMarketPriceIx] };
  }

  public async getMaxPriceInBinArrays(
    binArrayAccounts: BinArrayAccount[],
  ): Promise<string | null> {
    const supportLimitOrder = isSupportLimitOrder(this.lbPair);
    let maxBinId: number | null = null;
    for (const { account } of binArrayAccounts) {
      const [lowerBinId] = getBinArrayLowerUpperBinId(account.index);
      account.bins.forEach((bin, i) => {
        const binId = lowerBinId + i;
        if (
          getBinMaxAmountOut(bin, false, supportLimitOrder) !== 0n &&
          (maxBinId === null || binId > maxBinId)
        ) {
          maxBinId = binId;
        }
      });
    }

    if (maxBinId === null) return null;

    return this.fromPricePerLamport(
      Number(getPriceOfBinByBinId(maxBinId, this.lbPair.binStep)),
    );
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
  public async decreasePositionLength(
    position: Address,
    side: ResizeSide,
    length: number,
    owner: TransactionSigner,
    allowParallelExecution = true,
  ) {
    const positionAccount = await fetchEncodedAccount(this.rpc, position);
    assertAccountExists(positionAccount);

    const positionState = wrapPosition(position, positionAccount);

    const newWidth = positionState.width() - length;

    // 1. Cap if it exceeds the min position length
    if (newWidth <= 0) {
      // Position must have at least one bin
      length = length - Math.abs(newWidth) - 1;
    }

    const groupedIxs: Instruction[][] = [];

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    // 2. Split into multiple decrease position length ix to bypass stack size limit
    for (let i = length; i > 0; i -= Number(MAX_RESIZE_LENGTH)) {
      const lengthToReduce = Math.min(i, Number(MAX_RESIZE_LENGTH));

      const decreasePositionLengthIx = getDecreasePositionLengthInstruction(
        {
          position,
          owner,
          rentReceiver: positionState.owner(),
          eventAuthority,
          program: this.programAddress,
          lengthToRemove: lengthToReduce,
          side: Number(side),
        },
        { programAddress: this.programAddress },
      );

      groupedIxs.push([
        allowParallelExecution
          ? {
              // Trick to make each decrease position length transaction to be unique to allow parallel execution
              ...decreasePositionLengthIx,
              accounts: [
                ...decreasePositionLengthIx.accounts,
                {
                  address: getAddressDecoder().decode(
                    crypto.getRandomValues(new Uint8Array(32)),
                  ),
                  role: AccountRole.READONLY,
                },
              ],
            }
          : decreasePositionLengthIx,
      ]);
    }

    return groupedIxs.map((ixs) => {
      return { instructions: ixs };
    });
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
  public async increasePositionLength(
    position: Address,
    side: ResizeSide,
    length: number,
    funder: TransactionSigner,
    owner: TransactionSigner,
    allowParallelExecution = true,
  ) {
    const positionAccount = await fetchEncodedAccount(this.rpc, position);
    assertAccountExists(positionAccount);

    const positionState = wrapPosition(position, positionAccount);

    const newWidth = positionState.width() + length;

    // 1. Cap if it exceeds the max position length
    if (newWidth > Number(POSITION_MAX_LENGTH)) {
      length = Number(POSITION_MAX_LENGTH) - positionState.width();
    }

    const groupedIxs = await this.increasePositionLengthIxs(
      position,
      side,
      length,
      funder,
      owner,
      allowParallelExecution,
    );

    return groupedIxs.map((ixs) => {
      return { instructions: ixs };
    });
  }

  public async simulateRebalancePositionWithBalancedStrategy(
    positionAddress: Address,
    positionData: PositionData,
    strategy: StrategyType,
    topUpAmountX: bigint,
    topUpAmountY: bigint,
    xWithdrawBps: number,
    yWithdrawBps: number,
  ) {
    const rebalancePosition = await RebalancePosition.create({
      rpc: this.rpc,
      positionAddress,
      positionData,
      shouldClaimFee:
        positionData.feeOwner === DEFAULT_ADDRESS ||
        positionData.feeOwner === positionData.owner,
      shouldClaimReward: true,
      pairAddress: this.pubkey,
    });

    const rebalanceStrategyBuilder = new BalancedStrategyBuilder(
      rebalancePosition.lbPair.activeId,
      rebalancePosition.lbPair.binStep,
      positionData,
      topUpAmountX,
      topUpAmountY,
      xWithdrawBps,
      yWithdrawBps,
      strategy,
    );

    return this.simulateRebalancePositionWithStrategy(
      rebalancePosition,
      rebalanceStrategyBuilder,
    );
  }

  private async simulateRebalancePositionWithStrategy(
    rebalancePosition: RebalancePosition,
    rebalanceStrategy: RebalanceStrategyBuilder,
  ): Promise<
    RebalancePositionResponse & RebalancePositionBinArrayRentalCostQuote
  > {
    const { deposits, withdraws } =
      rebalanceStrategy.buildRebalanceStrategyParameters();

    const simulationResult = await rebalancePosition.simulateRebalance(
      this.rpc,
      this.lbPair.binStep,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
      withdraws,
      deposits,
    );

    const binArrayQuoteResult = await this.quoteBinArrayAccountsRentalCost(
      simulationResult.depositParams,
      simulationResult.withdrawParams,
      rebalancePosition.lbPair.activeId,
      rebalancePosition.expandedBinRanges,
    );

    return {
      rebalancePosition,
      simulationResult,
      ...binArrayQuoteResult,
    };
  }

  private async quoteBinArrayAccountsRentalCost(
    deposits: RebalanceAddLiquidityParam[],
    withdraws: RebalanceRemoveLiquidityParam[],
    activeId: number,
    expandedBinRanges: [number, number][],
  ): Promise<{
    binArrayExistence: Set<string>;
    binArrayCount: number;
    binArrayCost: number;
    bitmapExtensionCost: number;
  }> {
    const { binArrayBitmap, binArrayIndexes } =
      await getRebalanceBinArrayIndexesAndBitmapCoverage(
        deposits,
        withdraws,
        activeId,
        0,
        this.pubkey,
        this.programAddress,
        expandedBinRanges,
      );

    const binArrayPublicKeys = await Promise.all(
      binArrayIndexes.map(async (index) => {
        const [binArrayPubkey] = await deriveBinArray(
          this.pubkey,
          index,
          this.programAddress,
        );
        return binArrayPubkey;
      }),
    );

    const accountPublicKeys = [...binArrayPublicKeys];
    if (binArrayBitmap !== null) {
      accountPublicKeys.push(binArrayBitmap);
    }

    const accounts = await chunkedGetMultipleAccountInfos(
      this.rpc,
      accountPublicKeys,
    );

    const binArrayAccounts = accounts.splice(0, binArrayPublicKeys.length);

    let binArrayCount = 0;
    let bitmapExtensionCost = 0;

    const binArraySet = new Set<string>();

    for (let i = 0; i < binArrayAccounts.length; i++) {
      const binArrayAccount = binArrayAccounts[i];
      const binArrayPubkey = binArrayPublicKeys[i];
      if (!binArrayAccount.exists) {
        binArrayCount++;
      } else {
        binArraySet.add(binArrayPubkey);
      }
    }

    if (binArrayBitmap !== null) {
      const bitmapAccount = accounts.pop();
      if (!bitmapAccount?.exists) {
        bitmapExtensionCost = BIN_ARRAY_BITMAP_FEE;
      }
    }

    return {
      binArrayCost: binArrayCount * BIN_ARRAY_FEE,
      binArrayCount,
      binArrayExistence: binArraySet,
      bitmapExtensionCost,
    };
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
  public async simulateRebalancePosition(
    positionAddress: Address,
    positionData: PositionData,
    shouldClaimFee: boolean,
    shouldClaimReward: boolean,
    deposits: RebalanceWithDeposit[],
    withdraws: RebalanceWithWithdraw[],
  ): Promise<
    RebalancePositionResponse & RebalancePositionBinArrayRentalCostQuote
  > {
    const rebalancePosition = await RebalancePosition.create({
      rpc: this.rpc,
      positionAddress,
      positionData,
      shouldClaimFee,
      shouldClaimReward,
      pairAddress: this.pubkey,
    });

    const simulationResult = await rebalancePosition.simulateRebalance(
      this.rpc,
      this.lbPair.binStep,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
      withdraws,
      deposits,
    );

    const binArrayQuoteResult = await this.quoteBinArrayAccountsRentalCost(
      simulationResult.depositParams,
      simulationResult.withdrawParams,
      rebalancePosition.lbPair.activeId,
      rebalancePosition.expandedBinRanges,
    );

    return {
      rebalancePosition,
      simulationResult,
      ...binArrayQuoteResult,
    };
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
  public async rebalancePosition(
    rebalancePositionResponse: RebalancePositionResponse,
    maxActiveBinSlippage: number,
    owner: TransactionSigner,
    rentPayer?: TransactionSigner,
    slippage: number = 100,
  ) {
    const { rebalancePosition, simulationResult } = rebalancePositionResponse;
    const funder = rentPayer ?? owner;

    const {
      lbPair,
      shouldClaimFee,
      shouldClaimReward,
      address,
      expandedBinRanges,
    } = rebalancePosition;
    const { depositParams, withdrawParams } = simulationResult;

    const activeId = lbPair.activeId;

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(owner.address, "both", "both");

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];

    // The rebalance can only add MAX_RESIZE_LENGTH bins to the size of the position
    const width = getBinCount(
      rebalancePosition.lowerBinId,
      rebalancePosition.upperBinId,
    );
    const requiredWidth =
      Math.min(width + maxActiveBinSlippage, Number(POSITION_MAX_LENGTH)) -
      Number(MAX_RESIZE_LENGTH);
    if (
      requiredWidth >
      Math.max(rebalancePosition.initialWidth, Number(DEFAULT_BIN_PER_POSITION))
    ) {
      const growPositionIxs = await this.increasePositionLengthIxs(
        address,
        ResizeSide.Upper,
        requiredWidth - rebalancePosition.initialWidth,
        funder,
        owner,
        false,
      );
      preInstructions.push(...growPositionIxs.flat());
    }

    const harvestRewardRemainingAccountMetas: AccountMeta[] = [];

    if (shouldClaimReward) {
      for (const [idx, reward] of this.lbPair.rewardInfos.entries()) {
        if (reward.mint !== DEFAULT_ADDRESS) {
          const rewardTokenInfo = this.rewards[idx];
          const rewardTransferHookAccounts = await this.resolveTransferHook(
            rewardTokenInfo,
            "fromPool",
            owner.address,
          );
          slices.push({
            accountsType: {
              __kind: "TransferHookMultiReward",
              fields: [idx],
            },
            length: rewardTransferHookAccounts.length,
          });

          transferHookAccounts.push(...rewardTransferHookAccounts);

          const [userTokenRewardAddress] = await findAssociatedTokenPda({
            mint: reward.mint,
            owner: owner.address,
            tokenProgram: rewardTokenInfo.owner,
          });

          preInstructions.push(
            getCreateAssociatedTokenIdempotentInstruction({
              payer: funder,
              ata: userTokenRewardAddress,
              owner: owner.address,
              mint: reward.mint,
              tokenProgram: rewardTokenInfo.owner,
            }),
          );

          const rewardVault: AccountMeta = {
            address: reward.vault,
            role: AccountRole.WRITABLE,
          };

          const userTokenReward: AccountMeta = {
            address: userTokenRewardAddress,
            role: AccountRole.WRITABLE,
          };

          const rewardMint: AccountMeta = {
            address: reward.mint,
            role: AccountRole.READONLY,
          };

          const rewardTokenProgram: AccountMeta = {
            address: rewardTokenInfo.owner,
            role: AccountRole.READONLY,
          };

          harvestRewardRemainingAccountMetas.push(
            rewardVault,
            userTokenReward,
            rewardMint,
            rewardTokenProgram,
          );
        }
      }
    }

    const initBinArrayInstructions: Instruction[] = [];

    const { binArrayBitmap, binArrayIndexes } =
      await getRebalanceBinArrayIndexesAndBitmapCoverage(
        depositParams,
        withdrawParams,
        activeId,
        0,
        this.pubkey,
        this.programAddress,
        expandedBinRanges,
      );

    const {
      binArrayBitmap: windowBinArrayBitmap,
      binArrayIndexes: windowIndexes,
    } = await getRebalanceBinArrayIndexesAndBitmapCoverage(
      depositParams,
      withdrawParams,
      activeId,
      maxActiveBinSlippage,
      this.pubkey,
      this.programAddress,
      expandedBinRanges,
    );

    const requiredBinArrayIndexes = new Set(binArrayIndexes);
    const windowBinArrays = await fetchBinArrayExistence(
      this.rpc,
      this.pubkey,
      this.programAddress,
      windowIndexes,
    );
    const passedBinArrays = windowBinArrays.filter(
      ({ index, exists }) => exists || requiredBinArrayIndexes.has(index),
    );
    const binArrayPublicKeys = passedBinArrays.map(({ address }) => address);

    for (const { index, address, exists } of passedBinArrays) {
      if (!exists) {
        initBinArrayInstructions.push(
          getInitializeBinArrayInstruction(
            {
              binArray: address,
              funder,
              lbPair: this.pubkey,
              index,
            },
            { programAddress: this.programAddress },
          ),
        );
      }
    }

    if (binArrayBitmap !== null) {
      const [bitmapAccount] = await chunkedGetMultipleAccountInfos(this.rpc, [
        binArrayBitmap,
      ]);

      if (!bitmapAccount.exists) {
        const initBitmapExtensionIx =
          getInitializeBinArrayBitmapExtensionInstruction(
            {
              binArrayBitmapExtension: binArrayBitmap,
              funder,
              lbPair: this.pubkey,
            },
            { programAddress: this.programAddress },
          );
        preInstructions.push(initBitmapExtensionIx);
      }
    }

    const passedBinArrayBitmap = passedBinArrays.some(({ index }) =>
      isOverflowDefaultBinArrayBitmap(index),
    )
      ? windowBinArrayBitmap
      : null;

    const [
      { ataPubKey: userTokenX, ix: createUserTokenXIx },
      { ataPubKey: userTokenY, ix: createUserTokenYIx },
    ] = await Promise.all([
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenX.publicKey,
        owner.address,
        this.tokenX.owner,
        funder,
      ),
      getOrCreateATAInstruction(
        this.rpc,
        this.tokenY.publicKey,
        owner.address,
        this.tokenY.owner,
        funder,
      ),
    ]);
    createUserTokenXIx && preInstructions.push(createUserTokenXIx);
    createUserTokenYIx && preInstructions.push(createUserTokenYIx);

    slippage = capSlippagePercentage(slippage);

    const maxDepositXAmount = getSlippageMaxAmount(
      calculateTransferFeeIncludedAmount(
        simulationResult.actualAmountXDeposited,
        this.tokenX.mint,
        this.clock.epoch,
      ).amount,
      slippage,
    );

    const maxDepositYAmount = getSlippageMaxAmount(
      calculateTransferFeeIncludedAmount(
        simulationResult.actualAmountYDeposited,
        this.tokenY.mint,
        this.clock.epoch,
      ).amount,
      slippage,
    );

    const minWithdrawXAmount = getSlippageMinAmount(
      calculateTransferFeeExcludedAmount(
        simulationResult.actualAmountXWithdrawn,
        this.tokenX.mint,
        this.clock.epoch,
      ).amount,
      slippage,
    );

    const minWithdrawYAmount = getSlippageMinAmount(
      calculateTransferFeeExcludedAmount(
        simulationResult.actualAmountYWithdrawn,
        this.tokenY.mint,
        this.clock.epoch,
      ).amount,
      slippage,
    );

    const postInstructions: Array<Instruction> = [];

    // Add wrapSOL instructions if tokenX or tokenY is NATIVE_MINT
    if (
      this.tokenX.publicKey === NATIVE_MINT &&
      simulationResult.actualAmountXDeposited > 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const withdrawnAmountX =
        simulationResult.amountXDeposited -
        simulationResult.actualAmountXDeposited;
      const wrapSOLIx = wrapSOLInstruction(
        owner,
        userTokenX,
        maxDepositXAmount === U64_MAX
          ? calculateTransferFeeIncludedAmount(
              depositParams.reduce((total, add) => {
                const negate = (flag: number, value: number | bigint) =>
                  add.bitFlag & flag ? -BigInt(value) : BigInt(value);
                return toAmountIntoBins(
                  activeId - maxActiveBinSlippage,
                  add.minDeltaId,
                  add.maxDeltaId,
                  negate(0b100, add.deltaX),
                  negate(0b1000, add.deltaY),
                  negate(0b1, add.x0),
                  negate(0b10, add.y0),
                  this.lbPair.binStep,
                  add.favorXInActiveId,
                ).reduce((sum, bin) => sum + bin.amountX, total);
              }, 0n) - withdrawnAmountX,
              this.tokenX.mint,
              this.clock.epoch,
            ).amount
          : maxDepositXAmount,
      );
      preInstructions.push(...wrapSOLIx);
    }

    if (
      this.tokenY.publicKey === NATIVE_MINT &&
      simulationResult.actualAmountYDeposited > 0n &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const wrapSOLIx = wrapSOLInstruction(
        owner,
        userTokenY,
        maxDepositYAmount === U64_MAX
          ? simulationResult.actualAmountYDeposited
          : maxDepositYAmount,
      );
      preInstructions.push(...wrapSOLIx);
    }

    // Add unwrapSOL instructions if tokenX or tokenY is NATIVE_MINT
    if (
      (this.tokenX.publicKey === NATIVE_MINT ||
        this.tokenY.publicKey === NATIVE_MINT) &&
      !this.opt?.skipSolWrappingOperation
    ) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(owner);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }

    const rebalanceLiquidityIx = getRebalanceLiquidityInstruction(
      {
        lbPair: this.pubkey,
        binArrayBitmapExtension: passedBinArrayBitmap,
        position: address,
        owner,
        userTokenX,
        userTokenY,
        reserveX: this.lbPair.reserveX,
        reserveY: this.lbPair.reserveY,
        tokenXMint: this.tokenX.publicKey,
        tokenYMint: this.tokenY.publicKey,
        tokenXProgram: this.tokenX.owner,
        tokenYProgram: this.tokenY.owner,
        memoProgram: MEMO_PROGRAM_ID,
        rentPayer: funder,
        eventAuthority,
        program: this.programAddress,
        params: {
          adds: depositParams,
          removes: withdrawParams,
          activeId,
          shouldClaimFee,
          shouldClaimReward,
          maxActiveBinSlippage,
          maxDepositXAmount,
          maxDepositYAmount,
          minWithdrawXAmount,
          minWithdrawYAmount,
          shrinkMode: ShrinkMode.ShrinkBoth,
          padding: REBALANCE_POSITION_PADDING,
        },
        remainingAccountsInfo: {
          slices,
        },
      },
      { programAddress: this.programAddress },
    );

    const instruction = {
      ...rebalanceLiquidityIx,
      accounts: [
        ...rebalanceLiquidityIx.accounts,
        ...transferHookAccounts,
        ...binArrayPublicKeys.map((binArrayPubkey) => {
          return {
            address: binArrayPubkey,
            role: AccountRole.WRITABLE,
          };
        }),
        ...(harvestRewardRemainingAccountMetas.length > 0
          ? [
              derivePlaceHolderAccountMeta(this.programAddress),
              ...harvestRewardRemainingAccountMetas,
            ]
          : []),
      ],
    };

    const rebalancePositionInstruction = [
      ...preInstructions,
      instruction,
      ...postInstructions,
    ];

    return {
      initBinArrayInstructions,
      rebalancePositionInstruction,
    };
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
  public async createExtendedEmptyPosition(
    lowerBinid: number,
    upperBinId: number,
    position: TransactionSigner,
    owner: TransactionSigner,
  ) {
    const positionWidth = upperBinId - lowerBinid + 1;
    const basePositionWidth = Math.min(
      positionWidth,
      Number(DEFAULT_BIN_PER_POSITION),
    );

    const ixs = await this.createInitAndExtendPositionIx(
      lowerBinid,
      upperBinId,
      basePositionWidth,
      owner,
      position,
    );

    return { instructions: ixs };
  }

  /**
   * Enables permissionless fee claiming for a position.
   * Anyone can then claim its fees to the owner, as often as they like and for part of the range. A Token 2022 mint with a transfer fee charges it on each claim, so when the fee has a maximum, many small claims cost the owner more than one.
   * @param
   *    - `position`: The address of the position account.
   *    - `owner`: The signer of the position owner.
   * @returns {Promise<{ instructions: Instruction[] }>} The instructions that set the position permission bit for fee claiming.
   */
  public async enablePositionPermissionlessClaimFee({
    position,
    owner,
  }: {
    position: Address;
    owner: TransactionSigner;
  }) {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const enablePositionPermissionlessClaimFeeIx =
      getSetPermissionlessOperationBitsInstruction(
        {
          position,
          owner,
          eventAuthority,
          program: this.programAddress,
          bits: encodePositionPermissions([PositionPermission.ClaimFee]),
        },
        { programAddress: this.programAddress },
      );

    return { instructions: [enablePositionPermissionlessClaimFeeIx] };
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
  public async placeLimitOrder({
    owner,
    payer,
    sender,
    limitOrder,
    params,
  }: {
    owner: Address;
    payer: TransactionSigner;
    sender: TransactionSigner;
    limitOrder: TransactionSigner;
    params: Omit<PlaceLimitOrderParamsArgs, "padding">;
  }): Promise<{ instructions: Instruction[] }> {
    const isAskSide = Boolean(params.isAskSide);

    const relativeBin = isOption(params.relativeBin)
      ? unwrapOption(params.relativeBin)
      : params.relativeBin;
    const resolvedBinIds = params.bins.flatMap((bin) => {
      if (relativeBin == null) return [bin.id];

      const { activeId, maxActiveBinSlippage } = relativeBin;
      const lowerBinId = Math.max(
        bin.id + activeId - maxActiveBinSlippage,
        this.lbPair.parameters.minBinId,
      );
      const upperBinId = Math.min(
        bin.id + activeId + maxActiveBinSlippage,
        this.lbPair.parameters.maxBinId,
      );
      const binIds: number[] = [];
      for (
        let index = binIdToBinArrayIndex(lowerBinId);
        index <= binIdToBinArrayIndex(upperBinId);
        index++
      ) {
        binIds.push(getBinArrayLowerUpperBinId(index)[0]);
      }
      return binIds;
    });

    const required = await getBinArrayInfoForNonContiguousBinIds(
      relativeBin == null
        ? resolvedBinIds
        : params.bins.map((bin) => bin.id + relativeBin.activeId),
      this.programAddress,
      this.pubkey,
    );
    const slippageWindow = await getBinArrayInfoForNonContiguousBinIds(
      resolvedBinIds,
      this.programAddress,
      this.pubkey,
    );

    const requiredBinArrayIndexes = new Set(required.binArrayIndexes);
    const passedBinArrays = (
      await fetchBinArrayExistence(
        this.rpc,
        this.pubkey,
        this.programAddress,
        slippageWindow.binArrayIndexes,
      )
    ).filter(
      ({ index, exists }) => exists || requiredBinArrayIndexes.has(index),
    );
    const binArrayAccountMetas: AccountMeta[] = passedBinArrays.map(
      ({ address }) => ({ address, role: AccountRole.WRITABLE }),
    );
    const binArrayBitmapExtension = passedBinArrays.some(({ index }) =>
      isOverflowDefaultBinArrayBitmap(index),
    )
      ? slippageWindow.binArrayBitmapExtension
      : null;

    const preInstructions: Instruction[] = passedBinArrays
      .filter(({ exists }) => !exists)
      .map(({ index, address }) =>
        getInitializeBinArrayInstruction(
          {
            binArray: address,
            funder: payer,
            lbPair: this.pubkey,
            index,
          },
          { programAddress: this.programAddress },
        ),
      );
    const postInstructions: Instruction[] = [];

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    if (
      required.binArrayBitmapExtension !== null &&
      !this.binArrayBitmapExtension
    ) {
      const initializeBitmapExtensionIx =
        getInitializeBinArrayBitmapExtensionInstruction(
          {
            binArrayBitmapExtension: required.binArrayBitmapExtension,
            funder: payer,
            lbPair: this.pubkey,
          },
          { programAddress: this.programAddress },
        );

      preInstructions.push(initializeBitmapExtensionIx);
    }

    const depositToken = isAskSide ? this.tokenX : this.tokenY;
    const tokenMint = depositToken.publicKey;
    const tokenProgram = depositToken.owner;
    const transferHookAccounts = await this.resolveTransferHook(
      depositToken,
      "toPool",
      sender.address,
    );
    const slices: RemainingAccountsInfoSlice[] = [
      {
        accountsType: {
          __kind: isAskSide ? "TransferHookX" : "TransferHookY",
        },
        length: transferHookAccounts.length,
      },
    ];

    const [userTokenAddress] = await findAssociatedTokenPda({
      mint: tokenMint,
      owner: sender.address,
      tokenProgram,
    });

    if (tokenMint === NATIVE_MINT && !this.opt?.skipSolWrappingOperation) {
      const totalAmount = params.bins.reduce(
        (acc, { amount }) => acc + BigInt(amount),
        0n,
      );

      // Create ATA if it doesnt exist
      preInstructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: userTokenAddress,
          owner: sender.address,
          mint: NATIVE_MINT,
          tokenProgram: TOKEN_PROGRAM_ADDRESS,
        }),
      );

      const wrapSOLIxX = wrapSOLInstruction(
        sender,
        userTokenAddress,
        totalAmount,
      );
      preInstructions.push(...wrapSOLIxX);

      const unwrapSOLIX = await unwrapSOLInstruction(sender);
      postInstructions.push(unwrapSOLIX);
    }

    const placeLimitOrderIx = getPlaceLimitOrderInstruction(
      {
        lbPair: this.pubkey,
        binArrayBitmapExtension,
        reserve: depositToken.reserve,
        tokenMint,
        tokenProgram,
        limitOrder,
        userToken: userTokenAddress,
        sender,
        payer,
        owner,
        eventAuthority,
        program: this.programAddress,
        params: {
          ...params,
          // The program takes the bins in ascending order
          bins: [...params.bins].sort((a, b) => a.id - b.id),
          relativeBin: params.relativeBin ?? null,
          padding: new Uint8Array(16),
        },
        remainingAccountsInfo: {
          slices,
        },
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...preInstructions,
        {
          ...placeLimitOrderIx,
          accounts: [
            ...placeLimitOrderIx.accounts,
            ...transferHookAccounts,
            ...binArrayAccountMetas,
          ],
        },
        ...postInstructions,
      ],
    };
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
  public async cancelLimitOrder({
    limitOrderPubkey,
    owner,
    rentReceiver,
    binIds,
  }: {
    limitOrderPubkey: Address;
    owner: TransactionSigner;
    rentReceiver: Address;
    binIds: number[];
  }) {
    const sortedBinIds = [...binIds].sort((a, b) => a - b);

    const { slices, accounts: transferHookAccounts } =
      await this.getTransferHookAccounts(owner.address, "fromPool", "fromPool");

    const { binArrayAccountMetas, binArrayBitmapExtension } =
      await getBinArrayInfoForNonContiguousBinIds(
        sortedBinIds,
        this.programAddress,
        this.pubkey,
      );

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const preInstructions: Instruction[] = [];
    const postInstructions: Instruction[] = [];

    const [userTokenX] = await findAssociatedTokenPda({
      mint: this.tokenX.mint.address,
      owner: owner.address,
      tokenProgram: this.tokenX.owner,
    });

    const [userTokenY] = await findAssociatedTokenPda({
      mint: this.tokenY.mint.address,
      owner: owner.address,
      tokenProgram: this.tokenY.owner,
    });

    // cancel_limit_order always loads owner_token_x and owner_token_y; ensure both ATAs exist

    if (this.tokenX.mint.address === NATIVE_MINT) {
      if (!this.opt?.skipSolWrappingOperation) {
        preInstructions.push(
          getCreateAssociatedTokenIdempotentInstruction({
            payer: owner,
            ata: userTokenX,
            owner: owner.address,
            mint: this.tokenX.mint.address,
            tokenProgram: this.tokenX.owner,
          }),
        );

        postInstructions.push(await unwrapSOLInstruction(owner));
      }
    } else {
      preInstructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer: owner,
          ata: userTokenX,
          owner: owner.address,
          mint: this.tokenX.mint.address,
          tokenProgram: this.tokenX.owner,
        }),
      );
    }

    if (this.tokenY.mint.address === NATIVE_MINT) {
      if (!this.opt?.skipSolWrappingOperation) {
        preInstructions.push(
          getCreateAssociatedTokenIdempotentInstruction({
            payer: owner,
            ata: userTokenY,
            owner: owner.address,
            mint: this.tokenY.mint.address,
            tokenProgram: this.tokenY.owner,
          }),
        );

        postInstructions.push(await unwrapSOLInstruction(owner));
      }
    } else {
      preInstructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer: owner,
          ata: userTokenY,
          owner: owner.address,
          mint: this.tokenY.mint.address,
          tokenProgram: this.tokenY.owner,
        }),
      );
    }

    const closeLimitOrderIx = getCloseLimitOrderIfEmptyInstruction(
      {
        limitOrder: limitOrderPubkey,
        owner,
        rentReceiver,
        eventAuthority,
        program: this.programAddress,
      },
      { programAddress: this.programAddress },
    );

    postInstructions.push(closeLimitOrderIx);

    const cancelLimitOrderIx = getCancelLimitOrderInstruction(
      {
        lbPair: this.pubkey,
        reserveX: this.lbPair.reserveX,
        reserveY: this.lbPair.reserveY,
        binArrayBitmapExtension,
        tokenXMint: this.tokenX.mint.address,
        tokenYMint: this.tokenY.mint.address,
        limitOrder: limitOrderPubkey,
        ownerTokenX: userTokenX,
        ownerTokenY: userTokenY,
        owner,
        tokenXProgram: this.tokenX.owner,
        tokenYProgram: this.tokenY.owner,
        memoProgram: MEMO_PROGRAM_ID,
        eventAuthority,
        program: this.programAddress,
        bins: sortedBinIds,
        remainingAccountsInfo: {
          slices,
        },
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...preInstructions,
        {
          ...cancelLimitOrderIx,
          accounts: [
            ...cancelLimitOrderIx.accounts,
            ...transferHookAccounts,
            ...binArrayAccountMetas,
          ],
        },
        ...postInstructions,
      ],
    };
  }

  /**
   * Closes a limit-order account if it has no remaining open bins.
   * @param
   *    - `limitOrder`: The address of the limit-order account to close.
   *    - `owner`: The signer of the owner of the limit-order account.
   *    - `rentReceiver`: The account that receives reclaimed rent from the closed limit-order account.
   * @returns {Promise<{ instructions: Instruction[] }>} The instructions that close the limit-order account when it is empty.
   */
  public async closeLimitOrderIfEmpty({
    limitOrder,
    owner,
    rentReceiver,
  }: {
    limitOrder: Address;
    owner: TransactionSigner;
    rentReceiver: Address;
  }) {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const closeLimitOrderIx = getCloseLimitOrderIfEmptyInstruction(
      {
        limitOrder,
        owner,
        rentReceiver,
        eventAuthority,
        program: this.programAddress,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [closeLimitOrderIx] };
  }

  private async createInitAndExtendPositionIx(
    lowerBinId: number,
    upperBinId: number,
    basePositionWidth: number,
    user: TransactionSigner,
    position: TransactionSigner,
  ) {
    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const createPositionIx = getInitializePositionInstruction(
      {
        payer: user,
        position,
        lbPair: this.pubkey,
        owner: user,
        eventAuthority,
        program: this.programAddress,
        lowerBinId,
        width: basePositionWidth,
      },
      { programAddress: this.programAddress },
    );

    const extendedBinCount = getExtendedPositionBinCount(
      lowerBinId,
      upperBinId,
    );

    if (extendedBinCount > 0) {
      const extendPositionIxs = await this.increasePositionLengthIxs(
        position.address,
        ResizeSide.Upper,
        extendedBinCount,
        user,
        user,
        false,
      );

      return [createPositionIx, ...extendPositionIxs.flat()];
    } else {
      return [createPositionIx];
    }
  }

  private async increasePositionLengthIxs(
    position: Address,
    side: ResizeSide,
    length: number,
    funder: TransactionSigner,
    positionOwner: TransactionSigner,
    allowParallelExecution = true,
  ) {
    // Split into multiple increase position length ix to bypass stack size limit
    const groupedIxs: Instruction[][] = [];

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    for (let i = 0; i < length; i += Number(MAX_RESIZE_LENGTH)) {
      const lengthToAdd = Math.min(length - i, Number(MAX_RESIZE_LENGTH));

      const increasePositionLengthIx = getIncreasePositionLengthInstruction(
        {
          lbPair: this.pubkey,
          position,
          owner: positionOwner,
          funder,
          eventAuthority,
          program: this.programAddress,
          lengthToAdd,
          side: Number(side),
        },
        { programAddress: this.programAddress },
      );

      groupedIxs.push([
        allowParallelExecution
          ? {
              // Trick to make each increase position length transaction to be unique to allow parallel execution
              ...increasePositionLengthIx,
              accounts: [
                ...increasePositionLengthIx.accounts,
                {
                  address: getAddressDecoder().decode(
                    crypto.getRandomValues(new Uint8Array(32)),
                  ),
                  role: AccountRole.READONLY,
                },
              ],
            }
          : increasePositionLengthIx,
      ]);
    }

    return groupedIxs;
  }

  /** Private static method */

  private static async getBinArrays(
    rpc: DlmmRpc,
    programAddress: Address,
    lbPairPubkey: Address,
  ): Promise<Array<BinArrayAccount>> {
    const accounts = await rpc
      .getProgramAccounts(programAddress, {
        encoding: "base64",
        filters: [
          {
            memcmp: {
              offset: 0n,
              bytes: getBase58Decoder().decode(
                BIN_ARRAY_DISCRIMINATOR,
              ) as Base58EncodedBytes,
              encoding: "base58",
            },
          },
          binArrayLbPairFilter(lbPairPubkey),
        ],
      })
      .send();

    return accounts.map(({ pubkey, account }) => ({
      publicKey: pubkey,
      account: getBinArrayDecoder().decode(
        getBase64Encoder().encode(account.data[0]),
      ),
    }));
  }

  private static async processPosition(
    programAddress: Address,
    lbPair: LbPair,
    clock: Clock,
    position: IPosition,
    baseMint: Account<Mint>,
    quoteMint: Account<Mint>,
    rewardMint0: Account<Mint> | null,
    rewardMint1: Account<Mint> | null,
    binArrayMap: Map<String, BinArray>,
  ): Promise<PositionData | null> {
    const lbPairKey = position.lbPair();
    const lowerBinId = position.lowerBinId();
    const upperBinId = position.upperBinId();

    const posShares = position.liquidityShares();
    const lastUpdatedAt = position.lastUpdatedAt();
    const feeInfos = position.feeInfos();

    const totalClaimedFeeXAmount = position.totalClaimedFeeXAmount();
    const totalClaimedFeeYAmount = position.totalClaimedFeeYAmount();

    const positionRewardInfos = position.rewardInfos();

    const feeOwner = position.feeOwner();

    const tokenScale = TokenScale.fromMints(
      baseMint,
      quoteMint,
      Number(clock.unixTimestamp),
    );

    const bins = await this.getBinsBetweenLowerAndUpperBound(
      lbPairKey,
      lbPair,
      lowerBinId,
      upperBinId,
      baseMint.data.decimals,
      quoteMint.data.decimals,
      binArrayMap,
      programAddress,
      tokenScale,
    );

    if (!bins.length) return null;

    const positionData: PositionBinData[] = [];

    let totalXAmount = new Decimal(0);
    let totalYAmount = new Decimal(0);

    const ZERO = 0n;

    let feeX = ZERO;
    let feeY = ZERO;

    let rewards = [ZERO, ZERO];

    bins.forEach((bin, idx) => {
      const binSupply = bin.supply;
      const posShare = posShares[idx];

      const posBinRewardInfo = positionRewardInfos[idx];

      const positionXAmount =
        binSupply === ZERO ? ZERO : (posShare * bin.xAmount) / binSupply;

      const positionYAmount =
        binSupply === ZERO ? ZERO : (posShare * bin.yAmount) / binSupply;

      totalXAmount = totalXAmount.add(new Decimal(positionXAmount.toString()));
      totalYAmount = totalYAmount.add(new Decimal(positionYAmount.toString()));

      const feeInfo = feeInfos[idx];

      const newFeeX =
        posShare === 0n
          ? 0n
          : mulShr(
              posShares[idx] >> BigInt(SCALE_OFFSET),
              wrappingSubU128(
                bin.feeAmountXPerTokenStored,
                feeInfo.feeXPerTokenComplete,
              ),
              SCALE_OFFSET,
              Rounding.Down,
            );

      const newFeeY =
        posShare === 0n
          ? 0n
          : mulShr(
              posShares[idx] >> BigInt(SCALE_OFFSET),
              wrappingSubU128(
                bin.feeAmountYPerTokenStored,
                feeInfo.feeYPerTokenComplete,
              ),
              SCALE_OFFSET,
              Rounding.Down,
            );

      const claimableFeeX = newFeeX + feeInfo.feeXPending;
      const claimableFeeY = newFeeY + feeInfo.feeYPending;

      feeX = feeX + claimableFeeX;
      feeY = feeY + claimableFeeY;

      const claimableRewardsInBin = [0n, 0n];

      if (!isSupportLimitOrder(lbPair)) {
        for (let j = 0; j < claimableRewardsInBin.length; j++) {
          const pairRewardInfo = lbPair.rewardInfos[j];

          if (pairRewardInfo.mint !== DEFAULT_ADDRESS) {
            let rewardPerTokenStored = bin.rewardPerTokenStored[j];

            if (
              bin.binId == lbPair.activeId &&
              bin.supply >> BigInt(SCALE_OFFSET) > 0n
            ) {
              const currentTime = BigInt(
                Math.min(
                  Number(clock.unixTimestamp),
                  Number(pairRewardInfo.rewardDurationEnd),
                ),
              );

              const delta = currentTime - pairRewardInfo.lastUpdateTime;
              const liquiditySupply = bin.supply >> BigInt(SCALE_OFFSET);

              const rewardPerTokenStoredDelta =
                (pairRewardInfo.rewardRate * delta) / liquiditySupply;

              rewardPerTokenStored =
                rewardPerTokenStored + rewardPerTokenStoredDelta;
            }

            const delta = wrappingSubU128(
              rewardPerTokenStored,
              posBinRewardInfo.rewardPerTokenCompletes[j],
            );

            const newReward =
              posShares[idx] === 0n
                ? 0n
                : mulShr(
                    delta,
                    posShares[idx] >> BigInt(SCALE_OFFSET),
                    SCALE_OFFSET,
                    Rounding.Down,
                  );

            const claimableReward =
              newReward + posBinRewardInfo.rewardPendings[j];

            claimableRewardsInBin[j] =
              claimableRewardsInBin[j] + claimableReward;
            rewards[j] = rewards[j] + claimableReward;
          }
        }
      }

      positionData.push({
        binId: bin.binId,
        price: bin.price,
        pricePerToken: bin.pricePerToken,
        binXAmount: bin.xAmount.toString(),
        binYAmount: bin.yAmount.toString(),
        binLiquidity: binSupply.toString(),
        positionLiquidity: posShare.toString(),
        positionXAmount: positionXAmount.toString(),
        positionYAmount: positionYAmount.toString(),
        positionFeeXAmount: claimableFeeX.toString(),
        positionFeeYAmount: claimableFeeY.toString(),
        positionRewardAmount: claimableRewardsInBin.map((amount) =>
          amount.toString(),
        ),
        pricePerTokenScaled: bin.pricePerTokenScaled,
        positionXAmountScaled: tokenScale
          .scaleAmount(positionXAmount, true)
          .toString(),
        positionYAmountScaled: tokenScale
          .scaleAmount(positionYAmount, false)
          .toString(),
        positionFeeXAmountScaled: tokenScale
          .scaleAmount(claimableFeeX, true)
          .toString(),
        positionFeeYAmountScaled: tokenScale
          .scaleAmount(claimableFeeY, false)
          .toString(),
      });
    });

    const currentEpoch = clock.epoch;

    const feeXExcludeTransferFee = calculateTransferFeeExcludedAmount(
      feeX,
      baseMint,
      currentEpoch,
    ).amount;

    const feeYExcludeTransferFee = calculateTransferFeeExcludedAmount(
      feeY,
      quoteMint,
      currentEpoch,
    ).amount;

    const rewardOne = rewards[0];
    const rewardTwo = rewards[1];

    let rewardOneExcludeTransferFee = 0n;
    let rewardTwoExcludeTransferFee = 0n;

    if (rewardMint0) {
      rewardOneExcludeTransferFee = calculateTransferFeeExcludedAmount(
        rewardOne,
        rewardMint0,
        currentEpoch,
      ).amount;
    }

    if (rewardMint1) {
      rewardTwoExcludeTransferFee = calculateTransferFeeExcludedAmount(
        rewardTwo,
        rewardMint1,
        currentEpoch,
      ).amount;
    }

    const totalXAmountExcludeTransferFee = calculateTransferFeeExcludedAmount(
      BigInt(totalXAmount.floor().toFixed()),
      baseMint,
      currentEpoch,
    ).amount;

    const totalYAmountExcludeTransferFee = calculateTransferFeeExcludedAmount(
      BigInt(totalYAmount.floor().toFixed()),
      quoteMint,
      currentEpoch,
    ).amount;

    return {
      totalXAmount: totalXAmount.toString(),
      totalYAmount: totalYAmount.toString(),
      totalXAmountScaled: tokenScale.scaleAmount(totalXAmount, true).toString(),
      totalYAmountScaled: tokenScale
        .scaleAmount(totalYAmount, false)
        .toString(),
      positionBinData: positionData,
      lastUpdatedAt,
      lowerBinId,
      upperBinId,
      feeX,
      feeY,
      // `feeXScaled` and `feeYScaled` are bigint, so the fraction is discarded.
      feeXScaled: BigInt(tokenScale.scaleAmount(feeX, true).floor().toFixed(0)),
      feeYScaled: BigInt(
        tokenScale.scaleAmount(feeY, false).floor().toFixed(0),
      ),
      rewardOne,
      rewardTwo,
      feeOwner,
      totalClaimedFeeXAmount,
      totalClaimedFeeYAmount,
      totalXAmountExcludeTransferFee,
      totalYAmountExcludeTransferFee,
      rewardOneExcludeTransferFee,
      rewardTwoExcludeTransferFee,
      feeXExcludeTransferFee,
      feeYExcludeTransferFee,
      owner: position.owner(),
    };
  }

  private static async getBinsBetweenLowerAndUpperBound(
    lbPairKey: Address,
    lbPair: LbPair,
    lowerBinId: number,
    upperBinId: number,
    baseTokenDecimal: number,
    quoteTokenDecimal: number,
    binArrayMap: Map<String, BinArray>,
    programAddress: Address,
    tokenScale: TokenScale,
  ): Promise<BinLiquidity[]> {
    const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
    const upperBinArrayIndex = binIdToBinArrayIndex(upperBinId);

    let bins: BinLiquidity[] = [];

    for (
      let binArrayIndex = Number(lowerBinArrayIndex);
      binArrayIndex <= Number(upperBinArrayIndex);
      binArrayIndex++
    ) {
      const binArrayIndexBN = BigInt(binArrayIndex);
      const binArrayKey = (
        await deriveBinArray(lbPairKey, binArrayIndexBN, programAddress)
      )[0];

      const [lowerBinIdForBinArray] =
        getBinArrayLowerUpperBinId(binArrayIndexBN);

      const binArray = binArrayMap.get(binArrayKey);

      for (let i = 0; i < Number(MAX_BIN_ARRAY_SIZE); i++) {
        const binId = lowerBinIdForBinArray + i;

        if (binId >= lowerBinId && binId <= upperBinId) {
          if (!binArray) {
            bins.push(
              BinLiquidity.empty(
                binId,
                lbPair.binStep,
                baseTokenDecimal,
                quoteTokenDecimal,
                BIN_ARRAY_DEFAULT_VERSION,
                tokenScale,
              ),
            );
          } else {
            const bin = binArray.bins[i];

            bins.push(
              BinLiquidity.fromBin(
                bin,
                binId,
                lbPair.binStep,
                baseTokenDecimal,
                quoteTokenDecimal,
                binArray.version,
                lbPair,
                tokenScale,
              ),
            );
          }
        }
      }
    }

    return bins;
  }

  /** Private method */

  private processXYAmountDistribution(xYAmountDistribution: BinAndAmount[]) {
    let currentBinId: number | null = null;
    const xAmountDistribution: number[] = [];
    const yAmountDistribution: number[] = [];
    const binIds: number[] = [];

    xYAmountDistribution.forEach((binAndAmount) => {
      xAmountDistribution.push(binAndAmount.xAmountBpsOfTotal);
      yAmountDistribution.push(binAndAmount.yAmountBpsOfTotal);
      binIds.push(binAndAmount.binId);

      if (currentBinId && binAndAmount.binId !== currentBinId + 1) {
        throw new Error("Discontinuous Bin ID");
      } else {
        currentBinId = binAndAmount.binId;
      }
    });

    return {
      lowerBinId: xYAmountDistribution[0].binId,
      upperBinId: xYAmountDistribution[xYAmountDistribution.length - 1].binId,
      xAmountDistribution,
      yAmountDistribution,
      binIds,
    };
  }

  private async getBins(
    lbPairPubKey: Address,
    lowerBinId: number,
    upperBinId: number,
    baseTokenDecimal: number,
    quoteTokenDecimal: number,
    lowerBinArray?: BinArray,
    upperBinArray?: BinArray,
  ) {
    const lowerBinArrayIndex = binIdToBinArrayIndex(lowerBinId);
    const upperBinArrayIndex = binIdToBinArrayIndex(upperBinId);

    const hasCachedLowerBinArray = lowerBinArray != null;
    const hasCachedUpperBinArray = upperBinArray != null;
    const isSingleBinArray = lowerBinArrayIndex === upperBinArrayIndex;

    const lowerBinArrayIndexOffset = hasCachedLowerBinArray ? 1 : 0;
    const upperBinArrayIndexOffset = hasCachedUpperBinArray ? -1 : 0;

    const binArrayPubkeys = await Promise.all(
      range(
        Number(lowerBinArrayIndex) + lowerBinArrayIndexOffset,
        Number(upperBinArrayIndex) + upperBinArrayIndexOffset,
        async (i) =>
          (
            await deriveBinArray(lbPairPubKey, BigInt(i), this.programAddress)
          )[0],
      ),
    );
    const fetchedBinArrays =
      binArrayPubkeys.length !== 0
        ? (await chunkedGetMultipleAccountInfos(this.rpc, binArrayPubkeys)).map(
            (account) => (account.exists ? decodeBinArray(account).data : null),
          )
        : [];
    const binArrays = [
      ...(hasCachedLowerBinArray ? [lowerBinArray] : []),
      ...fetchedBinArrays,
      ...(hasCachedUpperBinArray &&
      !(isSingleBinArray && hasCachedLowerBinArray)
        ? [upperBinArray]
        : []),
    ];

    const binsById = new Map(
      binArrays
        .filter((x) => x != null)
        .flatMap(({ bins, index }) => {
          const [lowerBinId] = getBinArrayLowerUpperBinId(index);
          return bins.map((b, i) => [lowerBinId + i, b] as [number, Bin]);
        }),
    );
    const version =
      binArrays.find((binArray) => binArray != null)?.version ?? 1;

    return Array.from(
      enumerateBins(
        binsById,
        lowerBinId,
        upperBinId,
        this.lbPair.binStep,
        baseTokenDecimal,
        quoteTokenDecimal,
        version,
        this.lbPair,
        this.getTokenScale(),
      ),
    );
  }

  private async binArraysToBeCreate(
    lowerBinArrayIndex: bigint,
    upperBinArrayIndex: bigint,
  ) {
    const binArrayIndexes: bigint[] = Array.from(
      { length: Number(upperBinArrayIndex - lowerBinArrayIndex) + 1 },
      (_, index) => index + Number(lowerBinArrayIndex),
    ).map((idx) => BigInt(idx));

    const binArrays: Address[] = [];
    for (const idx of binArrayIndexes) {
      const [binArrayPubKey] = await deriveBinArray(
        this.pubkey,
        idx,
        this.programAddress,
      );
      binArrays.push(binArrayPubKey);
    }

    const binArrayAccounts = await chunkedGetMultipleAccountInfos(
      this.rpc,
      binArrays,
    );

    return binArrays.filter((_, index) => !binArrayAccounts[index]?.exists);
  }

  private async createBinArraysIfNeeded(
    binArrayIndexes: bigint[],
    funder: TransactionSigner,
  ): Promise<Instruction[]> {
    const ixs: Instruction[] = [];

    if (binArrayIndexes.some(isOverflowDefaultBinArrayBitmap)) {
      const [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
        this.pubkey,
        this.programAddress,
      );
      const [bitmapAccount] = await chunkedGetMultipleAccountInfos(this.rpc, [
        binArrayBitmapExtension,
      ]);

      if (!bitmapAccount.exists) {
        ixs.push(
          getInitializeBinArrayBitmapExtensionInstruction(
            { binArrayBitmapExtension, funder, lbPair: this.pubkey },
            { programAddress: this.programAddress },
          ),
        );
      }
    }

    for (const idx of binArrayIndexes) {
      const [binArrayKey] = await deriveBinArray(
        this.pubkey,
        idx,
        this.programAddress,
      );
      const [binArrayAccount] = await chunkedGetMultipleAccountInfos(this.rpc, [
        binArrayKey,
      ]);

      if (!binArrayAccount.exists) {
        ixs.push(
          getInitializeBinArrayInstruction(
            {
              binArray: binArrayKey,
              funder,
              lbPair: this.pubkey,
              index: idx,
            },
            { programAddress: this.programAddress },
          ),
        );
      }
    }
    return ixs;
  }

  public static updateVolatilityAccumulator(
    vParameter: vParameters,
    sParameter: sParameters,
    activeId: number,
  ) {
    const deltaId = Math.abs(vParameter.indexReference - activeId);
    const newVolatilityAccumulator =
      vParameter.volatilityReference + deltaId * BASIS_POINT_MAX;

    vParameter.volatilityAccumulator = Math.min(
      newVolatilityAccumulator,
      sParameter.maxVolatilityAccumulator,
    );
  }

  public static updateReference(
    activeId: number,
    vParameter: vParameters,
    sParameter: sParameters,
    currentTimestamp: number,
  ) {
    const elapsed = currentTimestamp - Number(vParameter.lastUpdateTimestamp);

    if (elapsed >= sParameter.filterPeriod) {
      vParameter.indexReference = activeId;
      if (elapsed < sParameter.decayPeriod) {
        const decayedVolatilityReference = Math.floor(
          (vParameter.volatilityAccumulator * sParameter.reductionFactor) /
            BASIS_POINT_MAX,
        );
        vParameter.volatilityReference = decayedVolatilityReference;
      } else {
        vParameter.volatilityReference = 0;
      }
    }
  }

  private async createClaimBuildMethod({
    owner,
    position,
  }: {
    owner: TransactionSigner;
    position: LbPosition;
  }): Promise<{ instructions: Instruction[] }[]> {
    // Avoid to attempt to load uninitialized bin array on the program
    const chunkedBinRange = chunkBinIds(
      getPositionBinsWithLiquidity(position.positionData).map(
        ({ binId }) => binId,
      ),
    );

    const claimTransactions: { instructions: Instruction[] }[] = [];

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    for (const {
      lowerBinId: chunkedLowerBinId,
      upperBinId: chunkedUpperBinId,
    } of chunkedBinRange) {
      const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
        chunkedLowerBinId,
        chunkedUpperBinId,
        this.pubkey,
        this.programAddress,
      );

      for (let i = 0; i < 2; i++) {
        const rewardInfo = this.lbPair.rewardInfos[i];
        if (!rewardInfo || rewardInfo.mint === DEFAULT_ADDRESS) continue;

        const preInstructions: Instruction[] = [];
        const [userRewardToken] = await findAssociatedTokenPda({
          mint: rewardInfo.mint,
          owner: position.positionData.owner,
          tokenProgram: this.rewards[i].owner,
        });

        const createUserTokenIx = getCreateAssociatedTokenIdempotentInstruction(
          {
            payer: owner,
            ata: userRewardToken,
            owner: position.positionData.owner,
            mint: rewardInfo.mint,
            tokenProgram: this.rewards[i].owner,
          },
        );

        preInstructions.push(createUserTokenIx);

        const { slices, accounts: transferHookAccounts } =
          await this.getRewardTransferHookAccounts(
            i,
            position.positionData.owner,
          );

        const claimRewardIx = getClaimReward2Instruction(
          {
            lbPair: this.pubkey,
            sender: owner,
            position: position.publicKey,
            rewardVault: rewardInfo.vault,
            rewardMint: rewardInfo.mint,
            tokenProgram: this.rewards[i].owner,
            userTokenAccount: userRewardToken,
            memoProgram: MEMO_PROGRAM_ID,
            eventAuthority,
            program: this.programAddress,
            rewardIndex: BigInt(i),
            minBinId: chunkedLowerBinId,
            maxBinId: chunkedUpperBinId,
            remainingAccountsInfo: {
              slices,
            },
          },
          { programAddress: this.programAddress },
        );

        claimTransactions.push({
          instructions: [
            ...preInstructions,
            {
              ...claimRewardIx,
              accounts: [
                ...claimRewardIx.accounts,
                ...transferHookAccounts,
                ...binArrayAccountsMeta,
              ],
            },
          ],
        });
      }
    }

    return claimTransactions;
  }

  private async createClaimSwapFeeMethod({
    owner,
    position,
  }: {
    owner: TransactionSigner;
    position: LbPosition;
  }): Promise<{ instructions: Instruction[] }[]> {
    // Avoid to attempt to load uninitialized bin array on the program
    const chunkedBinRange = chunkBinIds(
      getPositionBinsWithLiquidity(position.positionData).map(
        ({ binId }) => binId,
      ),
    );

    const claimFeeTxs: { instructions: Instruction[] }[] = [];

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    for (const {
      lowerBinId: chunkedLowerBinId,
      upperBinId: chunkedUpperBinId,
    } of chunkedBinRange) {
      const binArrayAccountsMeta = await getBinArrayAccountMetasCoverage(
        chunkedLowerBinId,
        chunkedUpperBinId,
        this.pubkey,
        this.programAddress,
      );

      const { feeOwner, owner: positionOwner } = position.positionData;

      const walletToReceiveFee =
        feeOwner === DEFAULT_ADDRESS ? positionOwner : feeOwner;

      const preInstructions: Instruction[] = [];

      const [userTokenX] = await findAssociatedTokenPda({
        mint: this.lbPair.tokenXMint,
        owner: walletToReceiveFee,
        tokenProgram: this.tokenX.owner,
      });

      const [userTokenY] = await findAssociatedTokenPda({
        mint: this.lbPair.tokenYMint,
        owner: walletToReceiveFee,
        tokenProgram: this.tokenY.owner,
      });

      const createUserTokenXIx = getCreateAssociatedTokenIdempotentInstruction({
        payer: owner,
        ata: userTokenX,
        owner: walletToReceiveFee,
        mint: this.lbPair.tokenXMint,
        tokenProgram: this.tokenX.owner,
      });

      const createUserTokenYIx = getCreateAssociatedTokenIdempotentInstruction({
        payer: owner,
        ata: userTokenY,
        owner: walletToReceiveFee,
        mint: this.lbPair.tokenYMint,
        tokenProgram: this.tokenY.owner,
      });

      preInstructions.push(createUserTokenXIx);
      preInstructions.push(createUserTokenYIx);

      const postInstructions: Array<Instruction> = [];
      if (
        [this.tokenX.publicKey, this.tokenY.publicKey].includes(NATIVE_MINT) &&
        walletToReceiveFee === owner.address &&
        !this.opt?.skipSolWrappingOperation
      ) {
        const closeWrappedSOLIx = await unwrapSOLInstruction(owner);
        closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
      }

      const { slices, accounts: transferHookAccounts } =
        await this.getTransferHookAccounts(
          walletToReceiveFee,
          "fromPool",
          "fromPool",
        );

      const claimFeeIx = getClaimFee2Instruction(
        {
          lbPair: this.pubkey,
          sender: owner,
          position: position.publicKey,
          reserveX: this.lbPair.reserveX,
          reserveY: this.lbPair.reserveY,
          tokenProgramX: this.tokenX.owner,
          tokenProgramY: this.tokenY.owner,
          tokenXMint: this.tokenX.publicKey,
          tokenYMint: this.tokenY.publicKey,
          userTokenX,
          userTokenY,
          memoProgram: MEMO_PROGRAM_ID,
          eventAuthority,
          program: this.programAddress,
          minBinId: chunkedLowerBinId,
          maxBinId: chunkedUpperBinId,
          remainingAccountsInfo: {
            slices,
          },
        },
        { programAddress: this.programAddress },
      );

      claimFeeTxs.push({
        instructions: [
          ...preInstructions,
          {
            ...claimFeeIx,
            accounts: [
              ...claimFeeIx.accounts,
              ...transferHookAccounts,
              ...binArrayAccountsMeta,
            ],
          },
          ...postInstructions,
        ],
      });
    }

    return claimFeeTxs;
  }

  /**
   * The slices and accounts of the transfer hooks for moving token X and token Y between the pool and the associated
   * token accounts of `owner`. An instruction that can move a token either way needs "both".
   */
  public async getTransferHookAccounts(
    owner: Address,
    directionX: TransferDirection,
    directionY: TransferDirection,
  ): Promise<{
    slices: RemainingAccountsInfoSlice[];
    accounts: AccountMeta[];
  }> {
    const [accountsX, accountsY] = await Promise.all([
      this.resolveTransferHook(this.tokenX, directionX, owner),
      this.resolveTransferHook(this.tokenY, directionY, owner),
    ]);
    return {
      slices: [
        {
          accountsType: { __kind: "TransferHookX" },
          length: accountsX.length,
        },
        {
          accountsType: { __kind: "TransferHookY" },
          length: accountsY.length,
        },
      ],
      accounts: [...accountsX, ...accountsY],
    };
  }

  private async getRewardTransferHookAccounts(
    rewardIndex: number,
    owner: Address,
  ): Promise<{
    slices: RemainingAccountsInfoSlice[];
    accounts: AccountMeta[];
  }> {
    const accounts = await this.resolveTransferHook(
      this.rewards[rewardIndex],
      "fromPool",
      owner,
    );
    return {
      slices: [
        {
          accountsType: { __kind: "TransferHookReward" },
          length: accounts.length,
        },
      ],
      accounts,
    };
  }

  private async resolveTransferHook(
    token: TokenReserve,
    direction: TransferDirection,
    owner: Address,
  ): Promise<AccountMeta[]> {
    if (token.transferHookAccountMetas.length === 0) return [];

    const [userToken] = await findAssociatedTokenPda({
      mint: token.publicKey,
      owner,
      tokenProgram: token.owner,
    });
    const transfers: TokenTransfer[] = [];
    if (direction !== "fromPool") {
      transfers.push({
        source: userToken,
        destination: token.reserve,
        authority: owner,
      });
    }
    if (direction !== "toPool") {
      transfers.push({
        source: token.reserve,
        destination: userToken,
        authority: this.pubkey,
        recipient: owner,
      });
    }
    const accounts = await Promise.all(
      transfers.map((transfer) =>
        resolveTransferHook(this.rpc, token.mint, transfer),
      ),
    );
    return accounts.flat();
  }

  /**
   * @deprecated Use `getTransferHookAccounts`. The accounts returned here do not fit a transfer hook whose accounts
   * depend on the transfer.
   */
  public getPotentialToken2022IxDataAndAccounts(
    actionType: ActionType,
    rewardIndex?: number,
  ): { slices: RemainingAccountsInfoSlice[]; accounts: AccountMeta[] } {
    if (actionType == ActionType.Liquidity) {
      return {
        slices: [
          {
            accountsType: {
              __kind: "TransferHookX",
            },
            length: this.tokenX.transferHookAccountMetas.length,
          },
          {
            accountsType: {
              __kind: "TransferHookY",
            },
            length: this.tokenY.transferHookAccountMetas.length,
          },
        ],
        accounts: this.tokenX.transferHookAccountMetas.concat(
          this.tokenY.transferHookAccountMetas,
        ),
      };
    }
    return {
      slices: [
        {
          accountsType: {
            __kind: "TransferHookReward",
          },
          length: this.rewards[rewardIndex].transferHookAccountMetas.length,
        },
      ],
      accounts: this.rewards[rewardIndex].transferHookAccountMetas,
    };
  }

  /**
   * Fetches the oracle account and returns an IDynamicOracle instance that can be
   * used to query TWAP (Time-Weighted Average Price) data.
   *
   * @returns An IDynamicOracle instance with methods like getActiveIdByTime,
   * getPriceByTime, getUiPriceByTime, etc.
   */
  public async getOracle(): Promise<IDynamicOracle> {
    const oracleAddress = this.lbPair.oracle;
    const accounts = await fetchEncodedAccounts(this.rpc, [
      oracleAddress,
      this.pubkey,
    ]);
    assertAccountsExist(accounts);
    const [oracleAccountInfo, lbPairAccountInfo] = accounts;

    const lbPairState: LbPair = decodeLbPair(lbPairAccountInfo).data;

    return wrapOracle(
      oracleAddress,
      oracleAccountInfo.data,
      this.lbPair.binStep,
      lbPairState.activeId,
      this.tokenX.mint.data.decimals,
      this.tokenY.mint.data.decimals,
    );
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
  public async increaseOracleLength(
    lengthToAdd: bigint,
    funder: TransactionSigner,
  ): Promise<{ instructions: Instruction[] }> {
    const oracleAddress = this.lbPair.oracle;

    const [eventAuthority] = await deriveEventAuthority(this.programAddress);

    const increaseOracleLengthIx = getIncreaseOracleLengthInstruction(
      {
        oracle: oracleAddress,
        funder,
        eventAuthority,
        program: this.programAddress,
        lengthToAdd,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [increaseOracleLengthIx] };
  }
}
