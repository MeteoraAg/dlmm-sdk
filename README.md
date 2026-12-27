# LB CLMM SDK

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
