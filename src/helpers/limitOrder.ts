import Decimal from "decimal.js";
import { type Mint } from "@solana-program/token-2022";
import {
  type Account,
  type Address,
  bytesEqual,
  type EncodedAccount,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { CollectFeeMode } from "../constants";
import { decodeLimitOrder, getLimitOrderBinDataDecoder } from "../generated";
import { getAmountIn } from "../math/bin";
import { Rounding } from "../math/utils";
import {
  Bin,
  BinArray,
  Clock,
  LbPair,
  LIMIT_ORDER_BIN_DATA_SIZE,
  LIMIT_ORDER_MIN_SIZE,
  LimitOrder,
  LimitOrderBinData,
  LimitOrderStatus,
} from "../types";
import { getAccountDiscriminator } from "./accounts";
import { binIdToBinArrayIndex, getBinFromBinArray } from "./binArray";
import { deriveBinArray } from "./derive";
import { calculateTransferFeeExcludedAmount } from "./token2022";

export function decodeLimitOrderBinData(
  limitOrder: LimitOrder,
  bytes: ReadonlyUint8Array,
): LimitOrderBinData[] {
  const limitOrderBinData: LimitOrderBinData[] = [];

  for (let i = 0; i < limitOrder.binCount; i++) {
    const offset = i * LIMIT_ORDER_BIN_DATA_SIZE;
    const data = bytes.subarray(offset, offset + LIMIT_ORDER_BIN_DATA_SIZE);
    const decodedLimitOrderBinData = getLimitOrderBinDataDecoder().decode(data);

    limitOrderBinData.push(decodedLimitOrderBinData);
  }

  return limitOrderBinData;
}

export interface ILimitOrderBinData {
  amount(): bigint;
  age(): number;
  binId(): number;
  isAsk(): boolean;
  isEmpty(): boolean;
}

export interface ILimitOrder {
  address(): Address;
  lbPair(): Address;
  owner(): Address;
  binCount(): number;
  orders(): ILimitOrderBinData[];
  getBinArrayIndexesCoverage(): bigint[];
  getBinArrayKeysCoverage(programAddress: Address): Promise<Address[]>;
  parseInfo(
    programAddress: Address,
    lbPair: LbPair,
    baseMint: Account<Mint>,
    quoteMint: Account<Mint>,
    clock: Clock,
    binArrayMap: Map<String, BinArray>,
  ): Promise<ParsedLimitOrder>;
}

export interface ParsedLimitOrderBinData {
  binId: number;
  empty: boolean;
  depositAmountX: string;
  depositAmountY: string;
  unfilledAmountX: string;
  unfilledAmountY: string;
  swappedAmountX: string;
  swappedAmountY: string;
  isAskSide: boolean;
  filledAmountX: string;
  filledAmountY: string;
  feeAmountX: string;
  feeAmountY: string;
  status: LimitOrderStatus;
}

export interface ParsedLimitOrder {
  totalDepositAmountX: string;
  totalDepositAmountY: string;
  limitOrderBinData: ParsedLimitOrderBinData[];
  totalUnfilledAmountX: string;
  totalUnfilledAmountY: string;
  totalFilledAmountX: string;
  totalFilledAmountY: string;
  totalSwappedAmountX: string;
  totalSwappedAmountY: string;
  totalFeeAmountX: string;
  totalFeeAmountY: string;
  transferFeeExcludedWithdrawableAmountX: string;
  transferFeeExcludedWithdrawableAmountY: string;
}

export class LimitOrderBinDataWrapper implements ILimitOrderBinData {
  constructor(public inner: LimitOrderBinData) {}

  amount(): bigint {
    return this.inner.amount;
  }

  age(): number {
    return this.inner.age;
  }

  binId(): number {
    return this.inner.binId;
  }

  isAsk(): boolean {
    return Boolean(this.inner.isAsk);
  }

  isEmpty(): boolean {
    return this.inner.age == 0 && this.inner.amount === 0n;
  }
}

export class LimitOrderV1Wrapper implements ILimitOrder {
  constructor(
    public limitOrderAddress: Address,
    public inner: LimitOrder,
    public limitOrderBinData: ILimitOrderBinData[],
  ) {}

  address(): Address {
    return this.limitOrderAddress;
  }

  lbPair(): Address {
    return this.inner.lbPair;
  }

  owner(): Address {
    return this.inner.owner;
  }

  binCount(): number {
    return this.inner.binCount;
  }

  orders(): ILimitOrderBinData[] {
    return this.limitOrderBinData;
  }

  getBinArrayIndexesCoverage(): bigint[] {
    const binArrayIndexes = new Set<bigint>();
    for (const bin of this.limitOrderBinData) {
      const binArrayIndex = binIdToBinArrayIndex(bin.binId());
      binArrayIndexes.add(binArrayIndex);
    }

    return [...binArrayIndexes];
  }

  getBinArrayKeysCoverage(programAddress: Address): Promise<Address[]> {
    return Promise.all(
      this.getBinArrayIndexesCoverage().map(
        async (index) =>
          (await deriveBinArray(this.lbPair(), index, programAddress))[0],
      ),
    );
  }

  async parseInfo(
    programAddress: Address,
    lbPair: LbPair,
    baseMint: Account<Mint>,
    quoteMint: Account<Mint>,
    clock: Clock,
    binArrayMap: Map<string, BinArray>,
  ): Promise<ParsedLimitOrder> {
    let totalAmountXDeposited = 0n;
    let totalAmountYDeposited = 0n;
    let totalFilledAmountX = 0n;
    let totalFilledAmountY = 0n;
    let totalUnfilledAmountX = 0n;
    let totalUnfilledAmountY = 0n;
    let totalSwappedAmountX = 0n;
    let totalSwappedAmountY = 0n;
    let totalFeeAmountX = 0n;
    let totalFeeAmountY = 0n;

    const collectFeeMode: CollectFeeMode = lbPair.parameters.collectFeeMode;
    const parsedLimitOrderBinData: ParsedLimitOrderBinData[] = [];

    const tokenXUiMultiplier = new Decimal(10).pow(
      new Decimal(baseMint.data.decimals),
    );
    const tokenYUiMultiplier = new Decimal(10).pow(
      new Decimal(quoteMint.data.decimals),
    );

    for (const loBin of this.limitOrderBinData) {
      const binArrayIndex = binIdToBinArrayIndex(loBin.binId());
      const binArrayPubkey = (
        await deriveBinArray(this.lbPair(), binArrayIndex, programAddress)
      )[0];

      const binArrayState = binArrayMap.get(binArrayPubkey);
      if (!binArrayState) {
        throw new Error("Missing bin array for limit order");
      }

      const bin = getBinFromBinArray(loBin.binId(), binArrayState);
      if (!bin) {
        throw new Error("Missing bin for limit order");
      }

      const limitOrderStatus = getLimitOrderStatus(loBin, bin);

      const updatedLimitOrderAmount = getUpdatedLimitOrderAmount(
        limitOrderStatus,
        loBin,
        bin,
        collectFeeMode,
      );

      let depositAmountX = 0n;
      let depositAmountY = 0n;
      let swappedAmountX = 0n;
      let swappedAmountY = 0n;
      let filledAmountX = 0n;
      let filledAmountY = 0n;
      let unFilledAmountX = 0n;
      let unFilledAmountY = 0n;
      let feeAmountX = 0n;
      let feeAmountY = 0n;

      if (loBin.isAsk()) {
        depositAmountX = loBin.amount();
        filledAmountX = updatedLimitOrderAmount.fulFilledAmount;
        unFilledAmountX = updatedLimitOrderAmount.unFilledAmount;
        swappedAmountY = updatedLimitOrderAmount.swappedAmount;
      } else {
        depositAmountY = loBin.amount();
        filledAmountY = updatedLimitOrderAmount.fulFilledAmount;
        unFilledAmountY = updatedLimitOrderAmount.unFilledAmount;
        swappedAmountX = updatedLimitOrderAmount.swappedAmount;
      }

      feeAmountX = updatedLimitOrderAmount.feeXAmount;
      feeAmountY = updatedLimitOrderAmount.feeYAmount;

      totalFeeAmountX = totalFeeAmountX + feeAmountX;
      totalFeeAmountY = totalFeeAmountY + feeAmountY;
      totalAmountXDeposited = totalAmountXDeposited + depositAmountX;
      totalAmountYDeposited = totalAmountYDeposited + depositAmountY;
      totalFilledAmountX = totalFilledAmountX + filledAmountX;
      totalFilledAmountY = totalFilledAmountY + filledAmountY;
      totalUnfilledAmountX = totalUnfilledAmountX + unFilledAmountX;
      totalUnfilledAmountY = totalUnfilledAmountY + unFilledAmountY;
      totalSwappedAmountX = totalSwappedAmountX + swappedAmountX;
      totalSwappedAmountY = totalSwappedAmountY + swappedAmountY;

      parsedLimitOrderBinData.push({
        binId: loBin.binId(),
        empty: loBin.isEmpty(),
        depositAmountX: new Decimal(depositAmountX.toString())
          .div(tokenXUiMultiplier)
          .toFixed(),
        depositAmountY: new Decimal(depositAmountY.toString())
          .div(tokenYUiMultiplier)
          .toFixed(),
        unfilledAmountX: new Decimal(unFilledAmountX.toString())
          .div(tokenXUiMultiplier)
          .toFixed(),
        unfilledAmountY: new Decimal(unFilledAmountY.toString())
          .div(tokenYUiMultiplier)
          .toFixed(),
        swappedAmountX: new Decimal(swappedAmountX.toString())
          .div(tokenXUiMultiplier)
          .toFixed(),
        swappedAmountY: new Decimal(swappedAmountY.toString())
          .div(tokenYUiMultiplier)
          .toFixed(),
        isAskSide: loBin.isAsk(),
        filledAmountX: new Decimal(filledAmountX.toString())
          .div(tokenXUiMultiplier)
          .toFixed(),
        filledAmountY: new Decimal(filledAmountY.toString())
          .div(tokenYUiMultiplier)
          .toFixed(),
        feeAmountX: new Decimal(feeAmountX.toString())
          .div(tokenXUiMultiplier)
          .toFixed(),
        feeAmountY: new Decimal(feeAmountY.toString())
          .div(tokenYUiMultiplier)
          .toFixed(),
        status: limitOrderStatus,
      });
    }

    const totalXAmount =
      totalFeeAmountX + totalSwappedAmountX + totalUnfilledAmountX;

    const totalYAmount =
      totalFeeAmountY + totalSwappedAmountY + totalUnfilledAmountY;

    const transferFeeExcludedWithdrawableAmountX =
      calculateTransferFeeExcludedAmount(
        totalXAmount,
        baseMint,
        clock.epoch,
      ).amount;

    const transferFeeExcludedWithdrawableAmountY =
      calculateTransferFeeExcludedAmount(
        totalYAmount,
        quoteMint,
        clock.epoch,
      ).amount;

    return {
      totalDepositAmountX: new Decimal(totalAmountXDeposited.toString())
        .div(tokenXUiMultiplier)
        .toFixed(),
      totalDepositAmountY: new Decimal(totalAmountYDeposited.toString())
        .div(tokenYUiMultiplier)
        .toFixed(),
      limitOrderBinData: parsedLimitOrderBinData,
      totalUnfilledAmountX: new Decimal(totalUnfilledAmountX.toString())
        .div(tokenXUiMultiplier)
        .toFixed(),
      totalUnfilledAmountY: new Decimal(totalUnfilledAmountY.toString())
        .div(tokenYUiMultiplier)
        .toFixed(),
      totalFilledAmountX: new Decimal(totalFilledAmountX.toString())
        .div(tokenXUiMultiplier)
        .toFixed(),
      totalFilledAmountY: new Decimal(totalFilledAmountY.toString())
        .div(tokenYUiMultiplier)
        .toFixed(),
      totalSwappedAmountX: new Decimal(totalSwappedAmountX.toString())
        .div(tokenXUiMultiplier)
        .toFixed(),
      totalSwappedAmountY: new Decimal(totalSwappedAmountY.toString())
        .div(tokenYUiMultiplier)
        .toFixed(),
      totalFeeAmountX: new Decimal(totalFeeAmountX.toString())
        .div(tokenXUiMultiplier)
        .toFixed(),
      totalFeeAmountY: new Decimal(totalFeeAmountY.toString())
        .div(tokenYUiMultiplier)
        .toFixed(),
      transferFeeExcludedWithdrawableAmountX: new Decimal(
        transferFeeExcludedWithdrawableAmountX.toString(),
      )
        .div(tokenXUiMultiplier)
        .toFixed(),
      transferFeeExcludedWithdrawableAmountY: new Decimal(
        transferFeeExcludedWithdrawableAmountY.toString(),
      )
        .div(tokenYUiMultiplier)
        .toFixed(),
    };
  }
}

function getUpdatedLimitOrderAmount(
  limitOrderStatus: LimitOrderStatus,
  limitOrderData: ILimitOrderBinData,
  bin: Bin,
  collectFeeMode: CollectFeeMode,
): {
  fulFilledAmount: bigint;
  unFilledAmount: bigint;
  swappedAmount: bigint;
  feeXAmount: bigint;
  feeYAmount: bigint;
} {
  let fulFilledAmount = 0n;
  let unFilledAmount = 0n;

  switch (limitOrderStatus) {
    case LimitOrderStatus.NotFilled:
      unFilledAmount = limitOrderData.amount();
      break;
    case LimitOrderStatus.PartialFilled:
      unFilledAmount =
        bin.processedOrderRemainingAmount === 0n
          ? 0n
          : (limitOrderData.amount() * bin.processedOrderRemainingAmount +
              (bin.totalProcessingOrderAmount - 1n)) /
            bin.totalProcessingOrderAmount;

      fulFilledAmount = limitOrderData.amount() - unFilledAmount;
      break;
    case LimitOrderStatus.Fulfilled:
      fulFilledAmount = limitOrderData.amount();
      break;
  }

  const swappedAmount = getAmountIn(
    fulFilledAmount,
    bin.price,
    !limitOrderData.isAsk(),
    Rounding.Down,
  );

  const { feeX, feeY } = calculateLimitOrderFee(
    fulFilledAmount,
    limitOrderData.isAsk(),
    collectFeeMode,
    bin,
  );

  return {
    fulFilledAmount,
    unFilledAmount,
    swappedAmount,
    feeXAmount: feeX,
    feeYAmount: feeY,
  };
}

function calculateLimitOrderFee(
  fulfilledAmount: bigint,
  isAskSide: boolean,
  collectFeeMode: CollectFeeMode,
  bin: Bin,
): {
  feeX: bigint;
  feeY: bigint;
} {
  if (
    fulfilledAmount === 0n ||
    (bin.fulfilledOrderAmountX === 0n && isAskSide) ||
    (bin.fulfilledOrderAmountY === 0n && !isAskSide)
  ) {
    return {
      feeX: 0n,
      feeY: 0n,
    };
  }

  let limitOrderFee = 0n;

  if (isAskSide) {
    limitOrderFee =
      (bin.limitOrderFeeAskSide * fulfilledAmount) / bin.fulfilledOrderAmountX;
  } else {
    limitOrderFee =
      (bin.limitOrderFeeBidSide * fulfilledAmount) / bin.fulfilledOrderAmountY;
  }

  switch (collectFeeMode) {
    case CollectFeeMode.InputOnly:
      if (isAskSide) {
        return {
          feeX: 0n,
          feeY: limitOrderFee,
        };
      } else {
        return {
          feeX: limitOrderFee,
          feeY: 0n,
        };
      }
    case CollectFeeMode.OnlyY:
      return {
        feeX: 0n,
        feeY: limitOrderFee,
      };
  }
}

function getLimitOrderStatus(
  limitOrderBinData: ILimitOrderBinData,
  bin: Bin,
): LimitOrderStatus {
  if (limitOrderBinData.age() == bin.orderAge) {
    return LimitOrderStatus.NotFilled;
  } else if (limitOrderBinData.age() + 1 == bin.orderAge) {
    if (
      bin.openOrderAmount === 0n &&
      bin.processedOrderRemainingAmount === 0n
    ) {
      return LimitOrderStatus.Fulfilled;
    } else {
      return LimitOrderStatus.PartialFilled;
    }
  } else if (limitOrderBinData.age() + 2 <= bin.orderAge) {
    return LimitOrderStatus.Fulfilled;
  } else {
    throw new Error("Fail to get limit order status");
  }
}

export function wrapLimitOrder(
  key: Address,
  account: EncodedAccount,
): ILimitOrder {
  const disc = account.data.subarray(0, 8);
  if (bytesEqual(disc, getAccountDiscriminator("limitOrder"))) {
    const state = decodeLimitOrder(account).data;

    const limitOrderBinData = decodeLimitOrderBinData(
      state,
      account.data.subarray(8 + LIMIT_ORDER_MIN_SIZE),
    ).map((binData) => new LimitOrderBinDataWrapper(binData));

    return new LimitOrderV1Wrapper(key, state, limitOrderBinData);
  } else {
    throw new Error("Unknown position account");
  }
}
