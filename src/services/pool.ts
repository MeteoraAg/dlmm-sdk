import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  Address,
  address,
  assertAccountExists,
  type Base58EncodedBytes,
  containsBytes,
  type Decoder,
  type EncodedAccount,
  fetchEncodedAccount,
  fetchEncodedAccounts,
  getBase58Decoder,
  getBase64Encoder,
  type GetProgramAccountsMemcmpFilter,
  Instruction,
  type MaybeEncodedAccount,
  none,
  some,
  TransactionSigner,
} from "@solana/kit";
import {
  CollectFeeMode,
  ConcreteFunctionType,
  NATIVE_MINT,
} from "../constants";
import { type DLMM } from "../dlmm";
import {
  decodeBinArray,
  decodeLbPair,
  decodePresetParameter2,
  fetchMaybeLbPair,
  getInitializeCustomizablePermissionlessLbPair2Instruction,
  getInitializeCustomizablePermissionlessLbPairInstruction,
  getInitializeLbPair2Instruction,
  getInitializeLbPairInstruction,
  getLbPairDecoder,
  getPresetParameter2Decoder,
  getPresetParameterDecoder,
  getSetActivationPointInstruction,
  getSetPairStatusInstruction,
  getSetPairStatusPermissionlessInstruction,
  PRESET_PARAMETER2_DISCRIMINATOR,
} from "../generated";
import {
  positionLbPairFilter,
  positionV2Filter,
  presetParameter2BaseFactorFilter,
  presetParameter2BaseFeePowerFactor,
  presetParameter2BinStepFilter,
} from "../helpers/accountFilters";
import {
  chunkedGetMultipleAccountInfos,
  chunkedGetProgramAccounts,
  getAccountDiscriminator,
} from "../helpers/accounts";
import {
  binIdToBinArrayIndex,
  deriveBinArrayBitmapExtension,
  isOverflowDefaultBinArrayBitmap,
} from "../helpers/binArray";
import {
  deriveCustomizablePermissionlessLbPair,
  deriveEventAuthority,
  deriveLbPair,
  deriveLbPair2,
  deriveLbPairWithPresetParamWithIndexKey,
  deriveOperator,
  deriveOracle,
  deriveReserve,
  deriveTokenBadge,
} from "../helpers/derive";
import { isSupportLimitOrder } from "../helpers/lbPair";
import { wrapPosition } from "../helpers/positionWrapper";
import { unwrapSOLInstruction, wrapSOLInstruction } from "../helpers/token";
import { getProgramAddress, Opt } from "../helpers/utils";
import { computeBaseFactorFromFeeBps } from "../math/utils";
import {
  AccountName,
  ActivationType,
  Clock,
  ClockLayout,
  DlmmRpc,
  GetPositionsOpt,
  InitCustomizablePermissionlessPairIx,
  LbPair,
  LbPairAccount,
  PairLockInfo,
  PairStatus,
  ProgramAccount,
} from "../types";
import { processPosition } from "./position";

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

export async function fetchProgramAccounts<T>(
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

export async function getLbPairs(
  rpc: DlmmRpc,
  opt?: Opt,
): Promise<LbPairAccount[]> {
  const programAddress = getProgramAddress(opt);
  return fetchProgramAccounts(
    rpc,
    programAddress,
    "lbPair",
    getLbPairDecoder(),
  );
}

export async function getPairPubkeyIfExists(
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

  let presetParametersWithIndex = await fetchProgramAccounts(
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

export async function getCustomizablePermissionlessLbPairIfExists(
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

export async function getAllPresetParameters(rpc: DlmmRpc, opt?: Opt) {
  const programAddress = getProgramAddress(opt);

  const [presetParameter, presetParameter2] = await Promise.all([
    fetchProgramAccounts(
      rpc,
      programAddress,
      "presetParameter",
      getPresetParameterDecoder(),
    ),
    fetchProgramAccounts(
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

export async function getLbPairLockInfo(
  dlmm: DLMM,
  lockDurationOpt?: number,
  getPositionsOpt?: GetPositionsOpt,
): Promise<PairLockInfo> {
  const lockDuration = lockDurationOpt | 0;

  const positionAccounts = await chunkedGetProgramAccounts(
    dlmm.rpc,
    dlmm.programAddress,
    [positionV2Filter(), positionLbPairFilter(dlmm.pubkey)],
    getPositionsOpt?.chunkSize,
    getPositionsOpt?.onChunkFetched,
    getPositionsOpt?.isParallelExecution,
  );

  const lbPairPositions = positionAccounts.map((acc) => {
    return wrapPosition(acc.pubkey, acc.account);
  });

  // filter positions has lock_release_point > currentTimestamp + lockDurationSecs
  const clockAccInfo = await fetchEncodedAccount(
    dlmm.rpc,
    SYSVAR_CLOCK_ADDRESS,
  );
  const clock = ClockLayout.decode(existingAccount(clockAccInfo).data) as Clock;

  const currentPoint =
    dlmm.lbPair.activationType == ActivationType.Slot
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
        dlmm.programAddress,
      );

      binArrayKeys.forEach((key) => {
        binArrayPubkeySetV2.add(key);
      });
    }),
  );

  const binArrayPubkeyArrayV2 = Array.from(binArrayPubkeySetV2);

  const binArraysAccInfo = await chunkedGetMultipleAccountInfos(
    dlmm.rpc,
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
      const positionData = await processPosition(
        dlmm.programAddress,
        dlmm.lbPair,
        clock,
        position,
        dlmm.tokenX.mint,
        dlmm.tokenY.mint,
        dlmm.rewards[0]?.mint,
        dlmm.rewards[1]?.mint,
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

export async function createCustomizablePermissionlessLbPair2(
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

  const [tokenXAccount, tokenYAccount, tokenBadgeXAccount, tokenBadgeYAccount] =
    await chunkedGetMultipleAccountInfos(rpc, [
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
    collectFeeMode: collectFeeMode ? collectFeeMode : CollectFeeMode.InputOnly,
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
      const wrapSOLIxX = wrapSOLInstruction(creatorKey, userTokenX, wrapAmount);
      preInstructions.push(...wrapSOLIxX);
    }
    if (tokenY === NATIVE_MINT) {
      const wrapSOLIxY = wrapSOLInstruction(creatorKey, userTokenY, wrapAmount);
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

export async function createCustomizablePermissionlessLbPair(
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
    collectFeeMode: collectFeeMode ? collectFeeMode : CollectFeeMode.InputOnly,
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
      const wrapSOLIxX = wrapSOLInstruction(creatorKey, userTokenX, wrapAmount);
      preInstructions.push(...wrapSOLIxX);
    }
    if (tokenY === NATIVE_MINT) {
      const wrapSOLIxY = wrapSOLInstruction(creatorKey, userTokenY, wrapAmount);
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

export async function createLbPair(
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

  const existsPool = await getPairPubkeyIfExists(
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

export async function createLbPair2(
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

  const [tokenXAccount, tokenYAccount, tokenBadgeXAccount, tokenBadgeYAccount] =
    await chunkedGetMultipleAccountInfos(rpc, [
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

  const existsPool = await getPairPubkeyIfExists(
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

export async function setPairStatusPermissionless(
  dlmm: DLMM,
  enable: boolean,
  creator: TransactionSigner,
) {
  const status: PairStatus = enable ? 0 : 1; // 0 = enable, 1 = disable

  const ix = getSetPairStatusPermissionlessInstruction(
    {
      lbPair: dlmm.pubkey,
      signer: creator,
      status,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [ix] };
}

export async function setActivationPoint(
  dlmm: DLMM,
  activationPoint: bigint,
  creator: TransactionSigner,
) {
  const setActivationPointIx = getSetActivationPointInstruction(
    {
      lbPair: dlmm.pubkey,
      signer: creator,
      activationPoint,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [setActivationPointIx] };
}

export async function setPairStatus(
  dlmm: DLMM,
  enabled: boolean,
  signer: TransactionSigner,
): Promise<{ instructions: Instruction[] }> {
  const pairStatus = enabled ? 0 : 1;
  const setPairStatusIx = getSetPairStatusInstruction(
    {
      lbPair: dlmm.pubkey,
      operator: await deriveOperator(signer.address, dlmm.programAddress),
      signer,
      status: pairStatus,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [setPairStatusIx] };
}
