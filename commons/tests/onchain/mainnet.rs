//! Copies of mainnet pairs, under `tests/fixtures`.
use anchor_spl::{
    token::spl_token,
    token_2022::spl_token_2022::{
        self,
        state::{Account as TokenAccount, AccountState, Mint},
    },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use dlmm_commons::{
    anchor_lang::{prelude::*, solana_program::program_pack::Pack},
    derive_bin_array_pda, derive_reserve_pda,
    dlmm::{
        self,
        accounts::{BinArray, LbPair},
    },
    LBError,
};

use crate::common::*;

const PAIRS: [&str; 3] = [
    "EtAdVRLFH22rjWh3mcUasKFF27WtHhsaCvK27tPFFWig",
    "B5Eia4cE71tKuEDaqPHucJLG2fxySKyKzLMewd2nUvoc",
    "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
];

fn set_account(env: &mut Env, address: Pubkey, owner: Pubkey, data: Vec<u8>) {
    let mut account = env.svm.get_account(&env.payer_address()).unwrap();
    account.lamports = env.svm.minimum_balance_for_rent_exemption(data.len()) + 1_000_000_000;
    account.data = data;
    account.owner = owner;
    env.svm.set_account(address, account).unwrap();
}

/// Loads a pair with its bin arrays, mints and reserves, funds the payer, and
/// puts the clock `elapsed` seconds after the pair's last swap.
fn load(name: &str, elapsed: i64) -> (Env, Pubkey) {
    let mut env = Env::new();
    let lb_pair = Pubkey::from_str_const(name);
    let read = |file: &str| {
        std::fs::read(format!(
            "{}/tests/fixtures/{name}/{file}.bin",
            env!("CARGO_MANIFEST_DIR")
        ))
    };

    set_account(&mut env, lb_pair, dlmm::ID, read("lb_pair").unwrap());
    env.use_fixture_periods(&lb_pair);
    let pool: LbPair = env.read(&lb_pair);
    set_account(&mut env, pool.oracle, dlmm::ID, read("oracle").unwrap());
    for file in ["bin_array_1", "bin_array_2"] {
        let data = read(file).unwrap();
        let bin_array: BinArray = bytemuck::pod_read_unaligned(&data[8..]);
        let address = derive_bin_array_pda(lb_pair, bin_array.index);
        set_account(&mut env, address, dlmm::ID, data);
    }

    let [program_x, program_y] = pool.get_token_programs().unwrap();
    for (mint, program, file, reserve) in [
        (pool.token_x_mint, program_x, "token_x_mint", "reserve_x"),
        (pool.token_y_mint, program_y, "token_y_mint", "reserve_y"),
    ] {
        match read(file) {
            Ok(data) => set_account(&mut env, mint, program, data),
            // Wrapped SOL, which the fixtures do not carry.
            Err(_) => {
                assert_eq!(mint, spl_token::native_mint::ID);
                let mut data = vec![0; Mint::LEN];
                Mint {
                    decimals: 9,
                    is_initialized: true,
                    ..Mint::default()
                }
                .pack_into_slice(&mut data);
                set_account(&mut env, mint, spl_token::ID, data);
            }
        }
        let reserve_address = derive_reserve_pda(mint, lb_pair);
        set_account(&mut env, reserve_address, program, read(reserve).unwrap());
        if mint == spl_token::native_mint::ID {
            let amount = env.balance(&reserve_address);
            let mut account = env.svm.get_account(&reserve_address).unwrap();
            account.lamports += amount;
            env.svm.set_account(reserve_address, account).unwrap();
        }
        let payer = env.payer_address();
        env.fund(&payer, &mint, u64::MAX / 4);
    }

    let mut clock = env.clock();
    let mut last_swap = pool.v_parameters.last_update_timestamp;
    clock.slot = 400_000_000;
    // Some of the pairs had not opened for swaps when they were copied.
    if pool.activation_type == 0 {
        clock.slot = clock.slot.max(pool.activation_point);
    } else {
        last_swap = last_swap.max(pool.activation_point as i64);
    }
    clock.unix_timestamp = last_swap + elapsed;
    env.svm.set_sysvar(&clock);

    (env, lb_pair)
}

/// What the two bin arrays of the fixtures hold of the output token.
fn liquidity(env: &Env, lb_pair: Pubkey, swap_for_y: bool) -> u64 {
    let pool = env.pool(&lb_pair);
    let active_index = BinArray::bin_id_to_bin_array_index(pool.active_id).unwrap();
    env.bin_arrays(lb_pair, &[active_index - 1, active_index, active_index + 1])
        .values()
        .flat_map(|bin_array| bin_array.bins)
        .map(|bin| {
            if swap_for_y {
                bin.amount_y
            } else {
                bin.amount_x
            }
        })
        .sum()
}

#[test]
fn fills_mainnet_pairs_both_ways() {
    for name in PAIRS {
        // Inside the filter period, inside the decay period and past it.
        for elapsed in [1, 7, 100_000] {
            for swap_for_y in [true, false] {
                let (mut env, lb_pair) = load(name, elapsed);
                let available = liquidity(&env, lb_pair, swap_for_y);
                assert!(available > 0, "{name} {swap_for_y}");

                for share in [100_000, 500, 20, 4] {
                    let amount = (available / share).max(2);
                    let quote = env.check_swap(Swap::exact_out(lb_pair, swap_for_y, amount));
                    env.check_swap(Swap::exact_in(
                        lb_pair,
                        swap_for_y,
                        quote.included_transfer_fee_amount_in,
                    ));
                    env.check_swap(
                        Swap::exact_out(lb_pair, swap_for_y, amount / 7 + 1).with_host_fee(),
                    );
                }
            }
        }
    }
}

/// A pair whose liquidity has run out on both sides.
#[test]
fn fails_on_an_empty_pair_like_the_program() {
    let name = "FJbEo74c2W4QLBBVUfUvi8VBWXtMdJVPuFpq2f6UV1iB";
    let dir = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    let env = &mut Env::new();

    for entry in std::fs::read_dir(dir).unwrap() {
        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(entry.unwrap().path()).unwrap()).unwrap();
        let address = json["pubkey"].as_str().unwrap().parse().unwrap();
        let owner = json["account"]["owner"].as_str().unwrap().parse().unwrap();
        let data = STANDARD
            .decode(json["account"]["data"][0].as_str().unwrap())
            .unwrap();
        set_account(env, address, owner, data);
    }

    let lb_pair = Pubkey::from_str_const(name);
    let pool = env.pool(&lb_pair);
    assert!(env.token_program(&pool.token_x_mint) != spl_token_2022::ID);
    // The fixtures were quoted only: add the accounts a swap needs.
    let oracle = std::fs::read(format!(
        "{}/tests/fixtures/{}/oracle.bin",
        env!("CARGO_MANIFEST_DIR"),
        PAIRS[0]
    ))
    .unwrap();
    set_account(env, pool.oracle, dlmm::ID, oracle);
    let payer = env.payer_address();
    for (mint, reserve) in [
        (pool.token_x_mint, pool.reserve_x),
        (pool.token_y_mint, pool.reserve_y),
    ] {
        env.fund(&payer, &mint, 10_000_000_000);
        let mut data = vec![0; TokenAccount::LEN];
        TokenAccount {
            mint,
            owner: lb_pair,
            state: AccountState::Initialized,
            ..TokenAccount::default()
        }
        .pack_into_slice(&mut data);
        set_account(env, reserve, spl_token::ID, data);
    }
    for swap_for_y in [true, false] {
        for swap in [
            Swap::exact_in(lb_pair, swap_for_y, 5_000_000_000),
            Swap::exact_out(lb_pair, swap_for_y, 5_000_000_000),
        ] {
            let code = env.quote(swap).unwrap_err();
            assert!(
                [
                    u32::from(LBError::PairInsufficientLiquidity),
                    u32::from(LBError::CannotFindNonZeroLiquidityBinArrayId),
                    u32::from(LBError::BitmapExtensionAccountIsNotProvided),
                ]
                .contains(&code),
                "{code}"
            );
            env.check_swap_error(swap, code);
        }
    }
}
