# DLMM CLI

Command line tool for the DLMM program.

## Build

The toolchain is pinned in `rust-toolchain.toml`, and rustup installs it on the first build.

```
cargo build -p cli
```

## Run

```
target/debug/cli --help
target/debug/cli <COMMAND> --help
```

Every command takes these options:

- `--provider.cluster`: `mainnet` (default), `testnet`, `devnet`, `localnet` or an RPC URL.
- `--provider.wallet`: path of the keypair that signs and pays. The default is `~/.config/solana/id.json`.
- `--priority-fee`: compute unit price in micro-lamports. Only some commands apply it.

```
target/debug/cli --provider.cluster devnet --provider.wallet <KEYPAIR> show-pair <LB_PAIR>
```

The program admin is a multisig. When the wallet cannot sign for it, `create-operator-account`, `close-operator-account` and `close-claim-protocol-fee-operator` send nothing and print the unsigned transaction message in base58, to import into the multisig.
