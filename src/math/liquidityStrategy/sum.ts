export function sumAmountX(bins: { amountX: bigint }[]) {
  return bins.reduce((acc, { amountX }) => acc + amountX, 0n);
}

export function sumAmountY(bins: { amountY: bigint }[]) {
  return bins.reduce((acc, { amountY }) => acc + amountY, 0n);
}
