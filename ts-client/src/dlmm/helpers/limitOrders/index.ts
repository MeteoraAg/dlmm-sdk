import {
  LIMIT_ORDER_BIN_DATA_SIZE,
  LimitOrder,
  LimitOrderBinData,
  LimitOrderBinDataLayout,
} from "../../types";

export * from "./wrapper";

export function decodeLimitOrderBinData(
  limitOrder: LimitOrder,
  bytes: Buffer,
): LimitOrderBinData[] {
  const limitOrderBinData: LimitOrderBinData[] = [];

  for (let i = 0; i < limitOrder.binCount; i++) {
    const offset = i * LIMIT_ORDER_BIN_DATA_SIZE;
    const data = bytes.subarray(offset, offset + LIMIT_ORDER_BIN_DATA_SIZE);
    limitOrderBinData.push(LimitOrderBinDataLayout.decode(data));
  }

  return limitOrderBinData;
}
