import {
  AccountRole,
  fetchEncodedAccount,
  unwrapOption,
  type Account,
  type AccountMeta,
  type Address,
  type EncodedAccount,
  type Rpc,
  type GetAccountInfoApi,
} from "@solana/kit";
import {
  decodeMint,
  findExtraAccountMetaListPda,
  resolveExtraAccountMetasForExecute,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  type Mint,
  type TransferFee,
} from "@solana-program/token-2022";
import Decimal from "decimal.js";
import { DEFAULT_ADDRESS } from "../constants";

const MAX_FEE_BASIS_POINTS = 10_000;
const ONE_IN_BASIS_POINTS = BigInt(MAX_FEE_BASIS_POINTS);

export interface TokenTransfer {
  source: Address;
  destination: Address;
  authority: Address;
  /** The owner of `destination` when the transaction can create it. */
  recipient?: Address;
}

function getTransferFeeConfig(mint: Account<Mint>) {
  return (
    unwrapOption(mint.data.extensions)?.find(
      (extension) => extension.__kind === "TransferFeeConfig",
    ) ?? null
  );
}

function getTransferHook(mint: Account<Mint>) {
  return (
    unwrapOption(mint.data.extensions)?.find(
      (extension) => extension.__kind === "TransferHook",
    ) ?? null
  );
}

function getScaledUiAmountConfig(mint: Account<Mint>) {
  return (
    unwrapOption(mint.data.extensions)?.find(
      (extension) => extension.__kind === "ScaledUiAmountConfig",
    ) ?? null
  );
}

function getEpochFee(
  transferFeeConfig: NonNullable<ReturnType<typeof getTransferFeeConfig>>,
  epoch: bigint,
): TransferFee {
  return epoch >= transferFeeConfig.newerTransferFee.epoch
    ? transferFeeConfig.newerTransferFee
    : transferFeeConfig.olderTransferFee;
}

function calculateFee(transferFee: TransferFee, preFeeAmount: bigint): bigint {
  const transferFeeBasisPoints = transferFee.transferFeeBasisPoints;
  if (transferFeeBasisPoints === 0 || preFeeAmount === 0n) {
    return 0n;
  }
  const numerator = preFeeAmount * BigInt(transferFeeBasisPoints);
  const rawFee = (numerator + ONE_IN_BASIS_POINTS - 1n) / ONE_IN_BASIS_POINTS;
  return rawFee > transferFee.maximumFee ? transferFee.maximumFee : rawFee;
}

export async function getMultipleMintsExtraAccountMetasForTransferHook(
  rpc: Rpc<GetAccountInfoApi>,
  mintAddressesWithAccountInfo: {
    mintAddress: Address;
    mintAccountInfo: EncodedAccount;
  }[],
): Promise<Map<String, AccountMeta[]>> {
  const extraAccountMetas = await Promise.all(
    mintAddressesWithAccountInfo.map(({ mintAddress, mintAccountInfo }) =>
      getExtraAccountMetasForTransferHook(rpc, mintAddress, mintAccountInfo),
    ),
  );

  const mintsWithHookAccountMap = new Map<String, AccountMeta[]>();

  for (let i = 0; i < extraAccountMetas.length; i++) {
    const { mintAddress } = mintAddressesWithAccountInfo[i];
    const transferHooks = extraAccountMetas[i];

    mintsWithHookAccountMap.set(mintAddress, transferHooks);
  }

  return mintsWithHookAccountMap;
}

export async function getExtraAccountMetasForTransferHook(
  rpc: Rpc<GetAccountInfoApi>,
  mintAddress: Address,
  mintAccountInfo: EncodedAccount,
) {
  if (
    mintAccountInfo.programAddress !== TOKEN_PROGRAM_ADDRESS &&
    mintAccountInfo.programAddress !== TOKEN_2022_PROGRAM_ADDRESS
  ) {
    return [];
  }

  // The accounts that depend on the transfer are placeholders
  return resolveTransferHook(rpc, decodeMint(mintAccountInfo), {
    source: DEFAULT_ADDRESS,
    destination: DEFAULT_ADDRESS,
    authority: DEFAULT_ADDRESS,
  });
}

export async function resolveTransferHook(
  rpc: Rpc<GetAccountInfoApi>,
  mint: Account<Mint>,
  { source, destination, authority, recipient }: TokenTransfer,
): Promise<AccountMeta[]> {
  const transferHook = getTransferHook(mint);

  if (!transferHook || transferHook.programId === DEFAULT_ADDRESS) {
    return [];
  }

  const [extraAccountMetaList] = await findExtraAccountMetaListPda(
    { mint: mint.address },
    { programAddress: transferHook.programId },
  );
  const listAccount = await fetchEncodedAccount(rpc, extraAccountMetaList);

  // Token 2022 program allow transfer hook program to be invoked without any accounts. https://github.com/solana-program/transfer-hook/blob/e00f3b5c591fd55b4aed6a1e9b1ccc502cb6da05/interface/src/onchain.rs#L37
  // The resolver throws for a list that is not initialized
  if (!listAccount.exists || listAccount.data.length === 0) {
    return [{ address: transferHook.programId, role: AccountRole.READONLY }];
  }

  return resolveExtraAccountMetasForExecute({
    rpc,
    transferHookProgramAddress: transferHook.programId,
    source,
    mint: mint.address,
    destination,
    owner: authority,
    recipient,
    amount: 0n,
  });
}

function calculatePreFeeAmount(
  transferFee: TransferFee,
  postFeeAmount: bigint,
) {
  if (postFeeAmount === 0n) {
    return 0n;
  }

  if (transferFee.transferFeeBasisPoints === 0) {
    return postFeeAmount;
  }

  const maximumFee = transferFee.maximumFee;

  if (transferFee.transferFeeBasisPoints === MAX_FEE_BASIS_POINTS) {
    return postFeeAmount + maximumFee;
  }

  const numerator = postFeeAmount * ONE_IN_BASIS_POINTS;
  const denominator =
    ONE_IN_BASIS_POINTS - BigInt(transferFee.transferFeeBasisPoints);

  const rawPreFeeAmount = (numerator + denominator - 1n) / denominator;

  if (rawPreFeeAmount - postFeeAmount >= maximumFee) {
    return postFeeAmount + maximumFee;
  }

  return rawPreFeeAmount;
}

function calculateInverseFee(transferFee: TransferFee, postFeeAmount: bigint) {
  const preFeeAmount = calculatePreFeeAmount(transferFee, postFeeAmount);
  return calculateFee(transferFee, preFeeAmount);
}

interface TransferFeeIncludedAmount {
  amount: bigint;
  transferFee: bigint;
}

export function calculateTransferFeeIncludedAmount(
  transferFeeExcludedAmount: bigint,
  mint: Account<Mint>,
  currentEpoch: bigint,
): TransferFeeIncludedAmount {
  if (transferFeeExcludedAmount === 0n) {
    return {
      amount: 0n,
      transferFee: 0n,
    };
  }

  const transferFeeConfig = getTransferFeeConfig(mint);

  if (transferFeeConfig === null) {
    return {
      amount: transferFeeExcludedAmount,
      transferFee: 0n,
    };
  }

  const epochFee = getEpochFee(transferFeeConfig, currentEpoch);

  const transferFee =
    epochFee.transferFeeBasisPoints == MAX_FEE_BASIS_POINTS
      ? epochFee.maximumFee
      : calculateInverseFee(epochFee, transferFeeExcludedAmount);

  const transferFeeIncludedAmount = transferFeeExcludedAmount + transferFee;

  return {
    amount: transferFeeIncludedAmount,
    transferFee,
  };
}

interface TransferFeeExcludedAmount {
  amount: bigint;
  transferFee: bigint;
}

export function calculateTransferFeeExcludedAmount(
  transferFeeIncludedAmount: bigint,
  mint: Account<Mint>,
  currentEpoch: bigint,
): TransferFeeExcludedAmount {
  const transferFeeConfig = getTransferFeeConfig(mint);
  if (transferFeeConfig === null) {
    return {
      amount: transferFeeIncludedAmount,
      transferFee: 0n,
    };
  }

  const transferFee = calculateFee(
    getEpochFee(transferFeeConfig, currentEpoch),
    transferFeeIncludedAmount,
  );

  const transferFeeExcludedAmount = transferFeeIncludedAmount - transferFee;

  return {
    amount: transferFeeExcludedAmount,
    transferFee,
  };
}

export function getScaledUiAmountMultiplier(
  mint: Account<Mint>,
  unixTimestamp: number,
): Decimal {
  const config = getScaledUiAmountConfig(mint);
  if (config === null) {
    return new Decimal(1);
  }

  const effectiveMultiplier =
    BigInt(unixTimestamp) >= config.newMultiplierEffectiveTimestamp
      ? config.newMultiplier
      : config.multiplier;

  if (!Number.isFinite(effectiveMultiplier) || effectiveMultiplier <= 0) {
    throw new Error(
      `Invalid ScaledUiAmount multiplier ${effectiveMultiplier} for mint ${mint.address}`,
    );
  }

  return new Decimal(effectiveMultiplier);
}

export class TokenScale {
  /** The quote multiplier divided by the base multiplier. */
  readonly priceFactor: Decimal;

  private constructor(
    readonly baseMultiplier: Decimal,
    readonly quoteMultiplier: Decimal,
  ) {
    this.priceFactor = quoteMultiplier.div(baseMultiplier);
  }

  static fromMints(
    baseMint: Account<Mint>,
    quoteMint: Account<Mint>,
    unixTimestamp: number,
  ): TokenScale {
    return new TokenScale(
      getScaledUiAmountMultiplier(baseMint, unixTimestamp),
      getScaledUiAmountMultiplier(quoteMint, unixTimestamp),
    );
  }

  scalePrice(price: Decimal): Decimal {
    return price.mul(this.priceFactor);
  }

  unscalePrice(price: Decimal): Decimal {
    return price.div(this.priceFactor);
  }

  scalePriceString(price: string): string {
    return this.priceFactor.eq(new Decimal(1))
      ? price
      : this.scalePrice(new Decimal(price)).toString();
  }

  scaleAmount(amount: bigint | Decimal, isBaseToken: boolean): Decimal {
    const multiplier = isBaseToken ? this.baseMultiplier : this.quoteMultiplier;
    const decimalAmount =
      amount instanceof Decimal ? amount : new Decimal(amount.toString());

    return decimalAmount.mul(multiplier);
  }
}
