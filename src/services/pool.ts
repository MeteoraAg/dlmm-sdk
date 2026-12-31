import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import {
  Address,
  assertAccountExists,
  type Base58EncodedBytes,
  containsBytes,
  type Decoder,
  fetchEncodedAccount,
  fetchEncodedAccounts,
  getBase58Decoder,
  getBase64Encoder,
  type GetProgramAccountsMemcmpFilter,
  Instruction,
  none,
  some,
  TransactionSigner,
} from "@solana/kit";
import {
  CollectFeeMode,
  ConcreteFunctionType,
  NATIVE_MINT,
} from "../constants";
import type { DLMM } from "../dlmm";
import {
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
import { SYSVAR_CLOCK_ADDRESS, SYSVAR_RENT_ADDRESS } from "../sysvars";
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
import { createAtaIdempotent, existingAccount } from "./common";
import { fetchPositionAccounts, toLbPosition } from "./position";

const base58Decoder = getBase58Decoder();
const base64Encoder = getBase64Encoder();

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

  const fetchLbPair = async (key: Address) => {
    const [account] = await chunkedGetMultipleAccountInfos(rpc, [key]);
    return decodeLbPair(account);
  };

  const [lbPair2Key] = await deriveLbPair2(
    tokenX,
    tokenY,
    binStep,
    baseFactor,
    programAddress,
  );
  const account2 = await fetchLbPair(lbPair2Key);
  if (account2.exists && matchesRequest(account2.data)) {
    return lbPair2Key;
  }

  const [lbPairKey] = await deriveLbPair(
    tokenX,
    tokenY,
    binStep,
    programAddress,
  );
  const account = await fetchLbPair(lbPairKey);
  if (
    account.exists &&
    account.data.parameters.baseFactor === baseFactor &&
    matchesRequest(account.data)
  ) {
    return lbPairKey;
  }

  const presetParameters = await fetchProgramAccounts(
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
  const matchingPresetParameters = presetParameters.filter(
    ({ account }) =>
      account.concreteFunctionType ===
        (concreteFunctionType ?? ConcreteFunctionType.LimitOrder) &&
      account.collectFeeMode === (collectFeeMode ?? CollectFeeMode.InputOnly),
  );

  const possibleLbPairKeys = await Promise.all(
    matchingPresetParameters.map(
      async ({ publicKey }) =>
        (
          await deriveLbPairWithPresetParamWithIndexKey(
            publicKey,
            tokenX,
            tokenY,
            programAddress,
          )
        )[0],
    ),
  );
  const accounts = await chunkedGetMultipleAccountInfos(
    rpc,
    possibleLbPairKeys,
  );

  return possibleLbPairKeys.find((_, i) => accounts[i].exists) ?? null;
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
    return account.exists ? lpPair : null;
  } catch {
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
  const lockDuration = (lockDurationOpt ?? 0) | 0;

  const positionAccounts = await chunkedGetProgramAccounts(
    dlmm.rpc,
    dlmm.programAddress,
    [positionV2Filter(), positionLbPairFilter(dlmm.pubkey)],
    getPositionsOpt?.chunkSize,
    getPositionsOpt?.onChunkFetched,
    getPositionsOpt?.isParallelExecution,
  );
  const lbPairPositions = positionAccounts.map((acc) =>
    wrapPosition(acc.pubkey, acc.account),
  );

  const clockAccount = await fetchEncodedAccount(
    dlmm.rpc,
    SYSVAR_CLOCK_ADDRESS,
  );
  const clock: Clock = ClockLayout.decode(existingAccount(clockAccount).data);

  const currentPoint =
    dlmm.lbPair.activationType === ActivationType.Slot
      ? clock.slot
      : clock.unixTimestamp;
  const minLockReleasePoint = currentPoint + BigInt(lockDuration);
  const positionsWithLock = lbPairPositions.filter(
    (p) => p.lockReleasePoint() > minLockReleasePoint,
  );

  if (positionsWithLock.length === 0) {
    return { positions: [] };
  }

  const { binArrayMap } = await fetchPositionAccounts(
    dlmm.rpc,
    dlmm.programAddress,
    positionsWithLock,
    [],
  );

  const positions = await Promise.all(
    positionsWithLock.map(async (position) => {
      const { positionData } = await toLbPosition(
        dlmm,
        dlmm.lbPair,
        clock,
        position,
        binArrayMap,
      );

      return {
        positionAddress: position.address(),
        owner: position.owner(),
        lockReleasePoint: Number(position.lockReleasePoint()),
        tokenXAmount: positionData.totalXAmount,
        tokenYAmount: positionData.totalYAmount,
      };
    }),
  );

  return { positions };
}

/** The token programs of the mints, and their token badges if they have one. */
async function fetchTokenProgramsAndBadges(
  rpc: DlmmRpc,
  tokenX: Address,
  tokenY: Address,
  programAddress: Address,
) {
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

  return {
    tokenProgramX: tokenXAccount.programAddress,
    tokenProgramY: tokenYAccount.programAddress,
    tokenBadgeX: tokenBadgeXAccount.exists ? tokenBadgeX : undefined,
    tokenBadgeY: tokenBadgeYAccount.exists ? tokenBadgeY : undefined,
  };
}

/** The accounts that every instruction creating a pair takes. */
async function getNewPairAccounts(
  lbPair: Address,
  tokenX: Address,
  tokenY: Address,
  activeId: number,
  programAddress: Address,
) {
  const [reserveX] = await deriveReserve(tokenX, lbPair, programAddress);
  const [reserveY] = await deriveReserve(tokenY, lbPair, programAddress);
  const [oracle] = await deriveOracle(lbPair, programAddress);
  const [eventAuthority] = await deriveEventAuthority(programAddress);
  const binArrayBitmapExtension = isOverflowDefaultBinArrayBitmap(
    binIdToBinArrayIndex(activeId),
  )
    ? (await deriveBinArrayBitmapExtension(lbPair, programAddress))[0]
    : undefined;

  return {
    lbPair,
    reserveX,
    reserveY,
    binArrayBitmapExtension,
    tokenMintX: tokenX,
    tokenMintY: tokenY,
    oracle,
    eventAuthority,
    program: programAddress,
  };
}

interface CustomizablePairArgs {
  binStep: number;
  activeId: number;
  feeBps: number;
  activationType: ActivationType;
  hasAlphaVault: boolean;
  activationPoint?: bigint;
  creatorPoolOnOffControl?: boolean;
  concreteFunctionType?: ConcreteFunctionType;
  collectFeeMode?: CollectFeeMode;
}

function getCustomizablePairParams({
  binStep,
  activeId,
  feeBps,
  activationType,
  hasAlphaVault,
  activationPoint,
  creatorPoolOnOffControl,
  concreteFunctionType,
  collectFeeMode,
}: CustomizablePairArgs): InitCustomizablePermissionlessPairIx {
  const [baseFactor, baseFeePowerFactor] = computeBaseFactorFromFeeBps(
    binStep,
    feeBps,
  );

  return {
    activeId,
    binStep,
    baseFactor,
    concreteFunctionType:
      concreteFunctionType || ConcreteFunctionType.LimitOrder,
    collectFeeMode: collectFeeMode || CollectFeeMode.InputOnly,
    activationType,
    activationPoint: activationPoint != null ? some(activationPoint) : none(),
    hasAlphaVault,
    creatorPoolOnOffControl: creatorPoolOnOffControl || false,
    baseFeePowerFactor,
    padding: new Uint8Array(60),
  };
}

/**
 * Creates the token accounts of the pool creator. For a SOL side, 1 lamport is
 * wrapped to initialize the account and unwrapped after the pool creation.
 */
async function prepareCreatorTokens(
  creator: TransactionSigner,
  tokenX: Address,
  tokenY: Address,
  tokenProgramX: Address,
  tokenProgramY: Address,
  opt?: Opt,
) {
  const userTokenX = await createAtaIdempotent(
    creator,
    creator.address,
    tokenX,
    tokenProgramX,
  );
  const userTokenY = await createAtaIdempotent(
    creator,
    creator.address,
    tokenY,
    tokenProgramY,
  );
  const preInstructions: Instruction[] = [
    userTokenX.instruction,
    userTokenY.instruction,
  ];
  const postInstructions: Instruction[] = [];

  if (
    (tokenX === NATIVE_MINT || tokenY === NATIVE_MINT) &&
    !opt?.skipSolWrappingOperation
  ) {
    if (tokenX === NATIVE_MINT) {
      preInstructions.push(...wrapSOLInstruction(creator, userTokenX.ata, 1n));
    }
    if (tokenY === NATIVE_MINT) {
      preInstructions.push(...wrapSOLInstruction(creator, userTokenY.ata, 1n));
    }
    postInstructions.push(await unwrapSOLInstruction(creator));
  }

  return {
    userTokenX: userTokenX.ata,
    userTokenY: userTokenY.ata,
    preInstructions,
    postInstructions,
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

  const tokenAccounts = await fetchTokenProgramsAndBadges(
    rpc,
    tokenX,
    tokenY,
    programAddress,
  );
  const [lbPair] = await deriveCustomizablePermissionlessLbPair(
    tokenX,
    tokenY,
    programAddress,
  );
  const pairAccounts = await getNewPairAccounts(
    lbPair,
    tokenX,
    tokenY,
    activeId,
    programAddress,
  );
  const params = getCustomizablePairParams({
    binStep,
    activeId,
    feeBps,
    activationType,
    hasAlphaVault,
    activationPoint,
    creatorPoolOnOffControl,
    concreteFunctionType,
    collectFeeMode,
  });
  const { userTokenX, userTokenY, preInstructions, postInstructions } =
    await prepareCreatorTokens(
      creatorKey,
      tokenX,
      tokenY,
      tokenAccounts.tokenProgramX,
      tokenAccounts.tokenProgramY,
      opt,
    );

  const ix = getInitializeCustomizablePermissionlessLbPair2Instruction(
    {
      ...tokenAccounts,
      ...pairAccounts,
      systemProgram: SYSTEM_PROGRAM_ADDRESS,
      userTokenX,
      userTokenY,
      funder: creatorKey,
      params,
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

  const pairAccounts = await getNewPairAccounts(
    lbPair,
    tokenX,
    tokenY,
    activeId,
    programAddress,
  );
  const params = getCustomizablePairParams({
    binStep,
    activeId,
    feeBps,
    activationType,
    hasAlphaVault,
    activationPoint,
    creatorPoolOnOffControl,
    concreteFunctionType,
    collectFeeMode,
  });
  if (params.baseFeePowerFactor !== 0) {
    throw "base factor for the give fee bps overflow u16";
  }

  const { userTokenX, userTokenY, preInstructions, postInstructions } =
    await prepareCreatorTokens(
      creatorKey,
      tokenX,
      tokenY,
      tokenXAccount.programAddress,
      tokenYAccount.programAddress,
      opt,
    );

  const ix = getInitializeCustomizablePermissionlessLbPairInstruction(
    {
      ...pairAccounts,
      systemProgram: SYSTEM_PROGRAM_ADDRESS,
      userTokenX,
      userTokenY,
      funder: creatorKey,
      params,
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

  const pairAccounts = await getNewPairAccounts(
    lbPair,
    tokenX,
    tokenY,
    activeId,
    programAddress,
  );

  const ix = getInitializeLbPairInstruction(
    {
      ...pairAccounts,
      funder,
      rent: SYSVAR_RENT_ADDRESS,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      presetParameter,
      systemProgram: SYSTEM_PROGRAM_ADDRESS,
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

  const tokenAccounts = await fetchTokenProgramsAndBadges(
    rpc,
    tokenX,
    tokenY,
    programAddress,
  );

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
  ) {
    throw new Error(`Preset parameter account ${presetParameter} not found`);
  }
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
    opt,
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

  const pairAccounts = await getNewPairAccounts(
    lbPair,
    tokenX,
    tokenY,
    activeId,
    programAddress,
  );

  const ix = getInitializeLbPair2Instruction(
    {
      ...tokenAccounts,
      ...pairAccounts,
      funder,
      presetParameter,
      systemProgram: SYSTEM_PROGRAM_ADDRESS,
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
  const status = enable ? PairStatus.Enabled : PairStatus.Disabled;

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
  const status = enabled ? PairStatus.Enabled : PairStatus.Disabled;
  const setPairStatusIx = getSetPairStatusInstruction(
    {
      lbPair: dlmm.pubkey,
      operator: await deriveOperator(signer.address, dlmm.programAddress),
      signer,
      status,
    },
    { programAddress: dlmm.programAddress },
  );

  return { instructions: [setPairStatusIx] };
}
