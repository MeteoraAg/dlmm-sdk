import type { ReadonlyUint8Array } from "@solana/kit";
import { getLimitOrderBinDataDecoder } from "../../../generated";
import {
  LIMIT_ORDER_BIN_DATA_SIZE,
  LimitOrder,
  LimitOrderBinData,
} from "../../types";

export * from "./wrapper";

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
