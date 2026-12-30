# LB CLMM SDK

[![Tracked on web3-discover](https://web3-discover.vercel.app/badge/meteora-met-season-2.svg)](https://web3-discover.vercel.app/airdrops/meteora-met-season-2)

#### Quote Testing

```
cargo t -p commons --test '*'
```

#### SDK Testing

```
1. cd ts-client
2. pnpm install
3. pnpm run test
```

#### CPI Example

[`examples/cpi`](./examples/cpi) is an Anchor program with one instruction for each DLMM instruction a user can call, from swaps and liquidity to limit orders.
