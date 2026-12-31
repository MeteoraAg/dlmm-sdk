use std::collections::HashMap;

use anchor_spl::{
    associated_token::get_associated_token_address_with_program_id,
    token::spl_token,
    token_2022::spl_token_2022::{
        self,
        extension::{transfer_fee, transfer_hook, ExtensionType},
        state::Mint,
    },
};
use dlmm_commons::{
    anchor_lang::{
        prelude::*,
        solana_program::{instruction::Instruction, system_instruction},
        Discriminator, InstructionData, ToAccountMetas,
    },
    calculate_transfer_fee_excluded_amount, derive_bin_array_bitmap_extension,
    derive_bin_array_pda, derive_customizable_permissionless_lb_pair, derive_event_authority_pda,
    derive_oracle_pda, derive_reserve_pda, derive_token_badge_pda,
    dlmm::{
        self,
        accounts::{BinArray, BinArrayBitmapExtension, LbPair, TokenBadge},
        client::{accounts, args},
        events::Swap3Evt,
        types::{
            BinLimitOrderAmount, CustomizableParams, LiquidityParameterByStrategy,
            PlaceLimitOrderParams, StrategyParameters, StrategyType,
        },
    },
    get_bin_array_pubkeys_for_swap, get_extra_account_metas_for_transfer_hook, quote_exact_in,
    quote_exact_out, remaining_accounts_from_hooks, QuoteExactInParams, QuoteExactOutParams,
    SwapQuote, TransferHookAccounts, TransferHookContext, MAX_RESIZE_LENGTH,
};
use litesvm::{types::TransactionMetadata, LiteSVM};
use litesvm_token::{CreateAssociatedTokenAccount, CreateMint};
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::{InstructionError, Transaction, TransactionError};

pub const TOKENS: u64 = 1_000_000;

/// The program of `tests/fixtures/transfer_hook_counter.so`.
pub const HOOK_PROGRAM: Pubkey =
    Pubkey::from_str_const("abcSyangMHdGzUGKhBhKoQzSFdJKUdkPGf5cbXVHpEw");

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MintKind {
    Token,
    /// Token-2022 with a transfer fee of 3% capped at 2 tokens.
    TransferFee,
    TransferHook,
}

pub struct Env {
    pub svm: LiteSVM,
    /// Fee payer, mint authority and default owner of everything.
    pub payer: Keypair,
}

#[derive(Debug, Clone, Copy)]
pub struct Swap {
    pub lb_pair: Pubkey,
    pub swap_for_y: bool,
    /// The input of `swap2`, or the output of `swap_exact_out2`.
    pub amount: u64,
    pub exact_out: bool,
    pub host_fee: bool,
}

impl Swap {
    pub fn exact_in(lb_pair: Pubkey, swap_for_y: bool, amount: u64) -> Self {
        Self {
            lb_pair,
            swap_for_y,
            amount,
            exact_out: false,
            host_fee: false,
        }
    }

    pub fn exact_out(lb_pair: Pubkey, swap_for_y: bool, amount: u64) -> Self {
        Self {
            exact_out: true,
            ..Self::exact_in(lb_pair, swap_for_y, amount)
        }
    }

    pub fn with_host_fee(self) -> Self {
        Self {
            host_fee: true,
            ..self
        }
    }
}

pub fn fixture(name: &str) -> String {
    format!("{}/../tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))
}

pub fn error_code(error: dlmm_commons::anchor_lang::error::Error) -> u32 {
    match error {
        dlmm_commons::anchor_lang::error::Error::AnchorError(error) => error.error_code_number,
        other => panic!("not an anchor error: {other}"),
    }
}

impl Env {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(dlmm::ID, fixture("lb_clmm.so"))
            .unwrap();
        svm.add_program_from_file(HOOK_PROGRAM, fixture("transfer_hook_counter.so"))
            .unwrap();

        let mut clock: Clock = svm.get_sysvar();
        clock.slot = 1_000;
        clock.unix_timestamp = 1_800_000_000;
        svm.set_sysvar(&clock);

        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 1_000_000_000_000).unwrap();
        Self { svm, payer }
    }

    pub fn payer_address(&self) -> Pubkey {
        self.payer.pubkey()
    }

    pub fn clock(&self) -> Clock {
        self.svm.get_sysvar()
    }

    pub fn warp(&mut self, seconds: i64) {
        let mut clock = self.clock();
        clock.slot += 1 + seconds as u64 * 2;
        clock.unix_timestamp += seconds;
        self.svm.set_sysvar(&clock);
    }

    pub fn send(
        &mut self,
        instruction: Instruction,
        signers: &[&Keypair],
    ) -> std::result::Result<TransactionMetadata, TransactionError> {
        self.svm.expire_blockhash();
        let limit = ComputeBudgetInstruction::set_compute_unit_limit(1_400_000);
        let mut all_signers = vec![&self.payer];
        all_signers.extend_from_slice(signers);
        let transaction = Transaction::new_signed_with_payer(
            &[limit, instruction],
            Some(&self.payer.pubkey()),
            &all_signers,
            self.svm.latest_blockhash(),
        );
        self.svm.send_transaction(transaction).map_err(|failure| {
            println!("{:#?}", failure.meta.logs);
            failure.err
        })
    }

    pub fn call(
        &mut self,
        accounts: impl ToAccountMetas,
        args: impl InstructionData,
        remaining_accounts: Vec<AccountMeta>,
        signers: &[&Keypair],
    ) -> TransactionMetadata {
        let instruction = instruction(accounts, args, remaining_accounts);
        self.send(instruction, signers).unwrap()
    }

    pub fn data(&self, address: &Pubkey) -> Vec<u8> {
        self.svm.get_account(address).unwrap().data
    }

    pub fn exists(&self, address: &Pubkey) -> bool {
        self.svm
            .get_account(address)
            .is_some_and(|account| account.lamports > 0)
    }

    pub fn read<T: bytemuck::Pod + Discriminator>(&self, address: &Pubkey) -> T {
        let data = self.data(address);
        assert_eq!(&data[..8], T::DISCRIMINATOR);
        bytemuck::pod_read_unaligned(&data[8..8 + size_of::<T>()])
    }

    pub fn write<T: bytemuck::Pod + Discriminator>(&mut self, address: &Pubkey, state: &T) {
        let mut account = self.svm.get_account(address).unwrap();
        account.data[8..8 + size_of::<T>()].copy_from_slice(bytemuck::bytes_of(state));
        self.svm.set_account(*address, account).unwrap();
    }

    pub fn pool(&self, lb_pair: &Pubkey) -> LbPair {
        self.read(lb_pair)
    }

    /// The program fixture is the local build, which decays volatility after 5
    /// and 10 seconds whatever the pool says, so the pool says the same.
    pub fn use_fixture_periods(&mut self, lb_pair: &Pubkey) {
        let mut pool = self.pool(lb_pair);
        pool.parameters.filter_period = 5;
        pool.parameters.decay_period = 10;
        self.write(lb_pair, &pool);
    }

    pub fn create_mint(&mut self, kind: MintKind) -> Pubkey {
        if kind == MintKind::Token {
            return CreateMint::new(&mut self.svm, &self.payer)
                .decimals(6)
                .send()
                .unwrap();
        }

        let mint = Keypair::new();
        let authority = self.payer.pubkey();
        let extension = match kind {
            MintKind::TransferFee => ExtensionType::TransferFeeConfig,
            _ => ExtensionType::TransferHook,
        };
        let space = ExtensionType::try_calculate_account_len::<Mint>(&[extension]).unwrap();
        let create = system_instruction::create_account(
            &authority,
            &mint.pubkey(),
            self.svm.minimum_balance_for_rent_exemption(space),
            space as u64,
            &spl_token_2022::ID,
        );
        self.send(create, &[&mint]).unwrap();

        let initialize_extension = match kind {
            MintKind::TransferFee => transfer_fee::instruction::initialize_transfer_fee_config(
                &spl_token_2022::ID,
                &mint.pubkey(),
                None,
                None,
                300,
                2 * TOKENS,
            ),
            _ => transfer_hook::instruction::initialize(
                &spl_token_2022::ID,
                &mint.pubkey(),
                Some(authority),
                Some(HOOK_PROGRAM),
            ),
        }
        .unwrap();
        self.send(initialize_extension, &[]).unwrap();
        let initialize_mint = spl_token_2022::instruction::initialize_mint2(
            &spl_token_2022::ID,
            &mint.pubkey(),
            &authority,
            None,
            6,
        )
        .unwrap();
        self.send(initialize_mint, &[]).unwrap();

        if kind == MintKind::TransferHook {
            self.initialize_hook(&mint.pubkey());
        }
        mint.pubkey()
    }

    fn initialize_hook(&mut self, mint: &Pubkey) {
        let initialize = Instruction {
            program_id: HOOK_PROGRAM,
            accounts: vec![
                AccountMeta::new(self.payer.pubkey(), true),
                AccountMeta::new(hook_pda(b"extra-account-metas", mint), false),
                AccountMeta::new_readonly(*mint, false),
                AccountMeta::new(hook_pda(b"counter", mint), false),
                AccountMeta::new_readonly(spl_token_2022::ID, false),
                AccountMeta::new_readonly(anchor_spl::associated_token::ID, false),
                AccountMeta::new_readonly(System::id(), false),
            ],
            data: vec![92, 197, 174, 197, 41, 124, 19, 3],
        };
        self.send(initialize, &[]).unwrap();
    }

    pub fn token_program(&self, mint: &Pubkey) -> Pubkey {
        self.svm.get_account(mint).unwrap().owner
    }

    pub fn ata(&self, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
        get_associated_token_address_with_program_id(owner, mint, &self.token_program(mint))
    }

    /// Creates the owner's token account and sets its balance.
    pub fn fund(&mut self, owner: &Pubkey, mint: &Pubkey, amount: u64) -> Pubkey {
        let address = self.ata(owner, mint);
        if !self.exists(&address) {
            let program = self.token_program(mint);
            CreateAssociatedTokenAccount::new(&mut self.svm, &self.payer, mint)
                .owner(owner)
                .token_program_id(&program)
                .send()
                .unwrap();
        }
        let mut account = self.svm.get_account(&address).unwrap();
        account.data[64..72].copy_from_slice(&amount.to_le_bytes());
        if *mint == spl_token::native_mint::ID {
            account.lamports = self
                .svm
                .minimum_balance_for_rent_exemption(account.data.len())
                + amount;
        }
        self.svm.set_account(address, account).unwrap();
        address
    }

    pub fn balance(&self, token_account: &Pubkey) -> u64 {
        u64::from_le_bytes(self.data(token_account)[64..72].try_into().unwrap())
    }

    /// A customizable pool with a base fee of `base_factor * bin_step * 10` in
    /// 1e9 units, and the payer funded in both tokens.
    pub fn create_pool(&mut self, mints: [MintKind; 2], params: CustomizableParams) -> Pubkey {
        let mint_x = self.create_mint(mints[0]);
        let mint_y = self.create_mint(mints[1]);
        let lb_pair = derive_customizable_permissionless_lb_pair(mint_x, mint_y);
        let creator = self.payer.pubkey();
        let user_token_x = self.fund(&creator, &mint_x, u64::MAX / 4);
        let user_token_y = self.fund(&creator, &mint_y, u64::MAX / 4);
        let badge = |env: &mut Env, mint: Pubkey, kind| {
            (kind == MintKind::TransferHook).then(|| env.set_token_badge(&mint))
        };
        let token_badge_x = badge(self, mint_x, mints[0]);
        let token_badge_y = badge(self, mint_y, mints[1]);

        self.call(
            accounts::InitializeCustomizablePermissionlessLbPair2 {
                lb_pair,
                bin_array_bitmap_extension: None,
                token_mint_x: mint_x,
                token_mint_y: mint_y,
                reserve_x: derive_reserve_pda(mint_x, lb_pair),
                reserve_y: derive_reserve_pda(mint_y, lb_pair),
                oracle: derive_oracle_pda(lb_pair),
                user_token_x,
                funder: creator,
                token_badge_x,
                token_badge_y,
                token_program_x: self.token_program(&mint_x),
                token_program_y: self.token_program(&mint_y),
                system_program: System::id(),
                user_token_y,
                event_authority: derive_event_authority_pda(),
                program: dlmm::ID,
            },
            args::InitializeCustomizablePermissionlessLbPair2 { params },
            vec![],
            &[],
        );
        self.use_fixture_periods(&lb_pair);
        lb_pair
    }

    fn set_token_badge(&mut self, mint: &Pubkey) -> Pubkey {
        let address = derive_token_badge_pda(*mint);
        let data = [TokenBadge::DISCRIMINATOR, mint.as_ref(), &[0; 128]].concat();
        let mut account = self.svm.get_account(mint).unwrap();
        account.lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        account.data = data;
        account.owner = dlmm::ID;
        self.svm.set_account(address, account).unwrap();
        address
    }

    pub fn initialize_bin_arrays(&mut self, lb_pair: Pubkey, lower_bin_id: i32, upper_bin_id: i32) {
        for index in BinArray::get_bin_array_indexes_coverage(lower_bin_id, upper_bin_id).unwrap() {
            let bin_array = derive_bin_array_pda(lb_pair, index.into());
            if self.exists(&bin_array) {
                continue;
            }
            self.call(
                accounts::InitializeBinArray {
                    lb_pair,
                    bin_array,
                    funder: self.payer.pubkey(),
                    system_program: System::id(),
                },
                args::InitializeBinArray {
                    index: index.into(),
                },
                vec![],
                &[],
            );
        }
    }

    pub fn initialize_bitmap_extension(&mut self, lb_pair: Pubkey) {
        self.call(
            accounts::InitializeBinArrayBitmapExtension {
                lb_pair,
                bin_array_bitmap_extension: derive_bin_array_bitmap_extension(lb_pair),
                funder: self.payer.pubkey(),
                system_program: System::id(),
                rent: Pubkey::from_str_const("SysvarRent111111111111111111111111111111111"),
            },
            args::InitializeBinArrayBitmapExtension {},
            vec![],
            &[],
        );
    }

    fn bitmap_extension_address(&self, lb_pair: Pubkey) -> Option<Pubkey> {
        let address = derive_bin_array_bitmap_extension(lb_pair);
        self.exists(&address).then_some(address)
    }

    pub fn bitmap_extension(&self, lb_pair: Pubkey) -> Option<BinArrayBitmapExtension> {
        self.bitmap_extension_address(lb_pair)
            .map(|address| self.read(&address))
    }

    pub fn bin_arrays(&self, lb_pair: Pubkey, indexes: &[i32]) -> HashMap<Pubkey, BinArray> {
        indexes
            .iter()
            .map(|&index| derive_bin_array_pda(lb_pair, index.into()))
            .filter(|address| self.exists(address))
            .map(|address| (address, self.read(&address)))
            .collect()
    }

    /// The hook accounts of a transfer of `mint`, resolved by the crate.
    pub fn hook_accounts(
        &self,
        mint: Pubkey,
        source: Pubkey,
        destination: Pubkey,
        authority: Pubkey,
        amount: u64,
    ) -> Vec<AccountMeta> {
        get_extra_account_metas_for_transfer_hook(
            mint,
            &self.data(&mint),
            TransferHookContext {
                source,
                destination,
                authority,
                amount,
            },
            |address| Ok(self.svm.get_account(&address).map(|account| account.data)),
        )
        .unwrap()
    }

    /// Creates a position of `width` bins and deposits `amounts` with the spot
    /// strategy.
    pub fn add_position(
        &mut self,
        lb_pair: Pubkey,
        lower_bin_id: i32,
        width: i32,
        amounts: [u64; 2],
    ) -> Pubkey {
        let pool = self.pool(&lb_pair);
        let owner = self.payer.pubkey();
        let upper_bin_id = lower_bin_id + width - 1;
        self.initialize_bin_arrays(lb_pair, lower_bin_id, upper_bin_id);
        let position = Keypair::new();
        self.call(
            accounts::InitializePosition2 {
                payer: owner,
                position: position.pubkey(),
                lb_pair,
                owner,
                system_program: System::id(),
                event_authority: derive_event_authority_pda(),
                program: dlmm::ID,
            },
            args::InitializePosition2 {
                lower_bin_id,
                width: width.min(70),
            },
            vec![],
            &[&position],
        );
        let mut length = width.min(70);
        while length < width {
            length = width.min(length + MAX_RESIZE_LENGTH as i32);
            self.call(
                accounts::IncreasePositionLength2 {
                    funder: owner,
                    lb_pair,
                    position: position.pubkey(),
                    owner,
                    system_program: System::id(),
                    event_authority: derive_event_authority_pda(),
                    program: dlmm::ID,
                },
                args::IncreasePositionLength2 {
                    minimum_upper_bin_id: lower_bin_id + length - 1,
                },
                vec![],
                &[],
            );
        }

        let (mint_x, mint_y) = (pool.token_x_mint, pool.token_y_mint);
        let user_token_x = self.ata(&owner, &mint_x);
        let user_token_y = self.ata(&owner, &mint_y);
        let hooks = TransferHookAccounts {
            transfer_hook_x: self.hook_accounts(
                mint_x,
                user_token_x,
                pool.reserve_x,
                owner,
                amounts[0],
            ),
            transfer_hook_y: self.hook_accounts(
                mint_y,
                user_token_y,
                pool.reserve_y,
                owner,
                amounts[1],
            ),
            ..Default::default()
        };
        let (remaining_accounts_info, mut remaining_accounts) =
            remaining_accounts_from_hooks(&hooks).unwrap();
        remaining_accounts.extend(
            BinArray::get_bin_array_account_metas_coverage(lower_bin_id, upper_bin_id, lb_pair)
                .unwrap(),
        );

        self.call(
            accounts::AddLiquidityByStrategy2 {
                position: position.pubkey(),
                lb_pair,
                bin_array_bitmap_extension: self.bitmap_extension_address(lb_pair),
                user_token_x,
                user_token_y,
                reserve_x: pool.reserve_x,
                reserve_y: pool.reserve_y,
                token_x_mint: mint_x,
                token_y_mint: mint_y,
                sender: owner,
                token_x_program: self.token_program(&mint_x),
                token_y_program: self.token_program(&mint_y),
                event_authority: derive_event_authority_pda(),
                program: dlmm::ID,
            },
            args::AddLiquidityByStrategy2 {
                liquidity_parameter: LiquidityParameterByStrategy {
                    amount_x: amounts[0],
                    amount_y: amounts[1],
                    active_id: pool.active_id,
                    max_active_bin_slippage: 0,
                    strategy_parameters: StrategyParameters {
                        min_bin_id: lower_bin_id,
                        max_bin_id: upper_bin_id,
                        strategy_type: StrategyType::SpotImBalanced,
                        parameteres: [0; 64],
                    },
                },
                remaining_accounts_info,
            },
            remaining_accounts,
            &[],
        );
        position.pubkey()
    }

    pub fn place_limit_order(
        &mut self,
        lb_pair: Pubkey,
        is_ask_side: bool,
        bins: &[(i32, u64)],
    ) -> Pubkey {
        let pool = self.pool(&lb_pair);
        let owner = self.payer.pubkey();
        let (mint, reserve) = if is_ask_side {
            (pool.token_x_mint, pool.reserve_x)
        } else {
            (pool.token_y_mint, pool.reserve_y)
        };
        for &(bin_id, _) in bins {
            self.initialize_bin_arrays(lb_pair, bin_id, bin_id);
        }
        let limit_order = Keypair::new();
        let user_token = self.ata(&owner, &mint);
        let mut remaining_accounts: Vec<_> =
            bin_array_indexes(bins.iter().map(|&(bin_id, _)| bin_id))
                .into_iter()
                .map(|index| AccountMeta::new(derive_bin_array_pda(lb_pair, index.into()), false))
                .collect();
        let hook = self.hook_accounts(mint, user_token, reserve, owner, 1);
        let hooks = if is_ask_side {
            TransferHookAccounts {
                transfer_hook_x: hook,
                ..Default::default()
            }
        } else {
            TransferHookAccounts {
                transfer_hook_y: hook,
                ..Default::default()
            }
        };
        let (remaining_accounts_info, mut all_accounts) =
            remaining_accounts_from_hooks(&hooks).unwrap();
        all_accounts.append(&mut remaining_accounts);

        self.call(
            accounts::PlaceLimitOrder {
                lb_pair,
                bin_array_bitmap_extension: self.bitmap_extension_address(lb_pair),
                reserve,
                token_mint: mint,
                limit_order: limit_order.pubkey(),
                payer: owner,
                owner,
                user_token,
                sender: owner,
                token_program: self.token_program(&mint),
                system_program: System::id(),
                event_authority: derive_event_authority_pda(),
                program: dlmm::ID,
            },
            args::PlaceLimitOrder {
                params: PlaceLimitOrderParams {
                    is_ask_side,
                    padding: [0; 16],
                    relative_bin: None,
                    bins: bins
                        .iter()
                        .map(|&(id, amount)| BinLimitOrderAmount { id, amount })
                        .collect(),
                },
                remaining_accounts_info,
            },
            all_accounts,
            &[&limit_order],
        );
        limit_order.pubkey()
    }

    pub fn quote(&self, swap: Swap) -> std::result::Result<SwapQuote, u32> {
        let pool = self.pool(&swap.lb_pair);
        let extension = self.bitmap_extension(swap.lb_pair);
        let clock = self.clock();
        let bin_arrays = get_bin_array_pubkeys_for_swap(
            swap.lb_pair,
            &pool,
            extension.as_ref(),
            swap.swap_for_y,
            8,
        )
        .map_err(error_code)?
        .into_iter()
        .filter(|address| self.exists(address))
        .map(|address| (address, self.read(&address)))
        .collect();
        let [input_mint, output_mint] = mints(&pool, swap.swap_for_y);
        let (input_mint_data, output_mint_data) = (self.data(&input_mint), self.data(&output_mint));

        if swap.exact_out {
            quote_exact_out(QuoteExactOutParams {
                pool_address: swap.lb_pair,
                pool: &pool,
                bin_arrays: &bin_arrays,
                bitmap_extension: extension.as_ref(),
                amount_out: swap.amount,
                swap_for_y: swap.swap_for_y,
                has_referral: swap.host_fee,
                swapper: Some(self.payer.pubkey()),
                clock: &clock,
                input_mint_data: &input_mint_data,
                output_mint_data: &output_mint_data,
            })
        } else {
            quote_exact_in(QuoteExactInParams {
                pool_address: swap.lb_pair,
                pool: &pool,
                bin_arrays: &bin_arrays,
                bitmap_extension: extension.as_ref(),
                amount_in: swap.amount,
                swap_for_y: swap.swap_for_y,
                has_referral: swap.host_fee,
                swapper: Some(self.payer.pubkey()),
                clock: &clock,
                input_mint_data: &input_mint_data,
                output_mint_data: &output_mint_data,
            })
        }
        .map_err(error_code)
    }

    /// The swap instruction, with `limit` as the minimum out or maximum in, and
    /// the host fee account.
    pub fn swap_instruction(&mut self, swap: Swap, limit: u64) -> (Instruction, Option<Pubkey>) {
        let pool = self.pool(&swap.lb_pair);
        let user = self.payer.pubkey();
        let [input_mint, output_mint] = mints(&pool, swap.swap_for_y);
        let user_token_in = self.ata(&user, &input_mint);
        let user_token_out = self.ata(&user, &output_mint);
        let (reserve_in, reserve_out) = if swap.swap_for_y {
            (pool.reserve_x, pool.reserve_y)
        } else {
            (pool.reserve_y, pool.reserve_x)
        };

        let host_fee_in = swap.host_fee.then(|| {
            // Which token the host is paid in follows from the fee mode.
            let fees_on_input = pool.parameters.collect_fee_mode == 0 || !swap.swap_for_y;
            let mint = if fees_on_input {
                input_mint
            } else {
                output_mint
            };
            let host = Keypair::new().pubkey();
            self.fund(&host, &mint, 0)
        });

        let hook_in = self.hook_accounts(input_mint, user_token_in, reserve_in, user, 1);
        let hook_out =
            self.hook_accounts(output_mint, reserve_out, user_token_out, swap.lb_pair, 1);
        let hook_referral = host_fee_in.map_or_else(Vec::new, |host| {
            let (mint, reserve) = if pool.parameters.collect_fee_mode == 0 || !swap.swap_for_y {
                (input_mint, reserve_in)
            } else {
                (output_mint, reserve_out)
            };
            self.hook_accounts(mint, reserve, host, swap.lb_pair, 1)
        });
        let (transfer_hook_x, transfer_hook_y) = if swap.swap_for_y {
            (hook_in, hook_out)
        } else {
            (hook_out, hook_in)
        };
        let (remaining_accounts_info, mut remaining_accounts) =
            remaining_accounts_from_hooks(&TransferHookAccounts {
                transfer_hook_x,
                transfer_hook_y,
                transfer_hook_referral: hook_referral,
                ..Default::default()
            })
            .unwrap();
        remaining_accounts.extend(self.swap_bin_arrays(swap));

        let accounts = accounts::Swap2 {
            lb_pair: swap.lb_pair,
            bin_array_bitmap_extension: self.bitmap_extension_address(swap.lb_pair),
            reserve_x: pool.reserve_x,
            reserve_y: pool.reserve_y,
            user_token_in,
            user_token_out,
            token_x_mint: pool.token_x_mint,
            token_y_mint: pool.token_y_mint,
            oracle: pool.oracle,
            host_fee_in,
            user,
            token_x_program: self.token_program(&pool.token_x_mint),
            token_y_program: self.token_program(&pool.token_y_mint),
            memo_program: anchor_spl::memo::ID,
            event_authority: derive_event_authority_pda(),
            program: dlmm::ID,
        };
        let instruction = if swap.exact_out {
            let accounts = accounts::SwapExactOut2 {
                lb_pair: accounts.lb_pair,
                bin_array_bitmap_extension: accounts.bin_array_bitmap_extension,
                reserve_x: accounts.reserve_x,
                reserve_y: accounts.reserve_y,
                user_token_in,
                user_token_out,
                token_x_mint: accounts.token_x_mint,
                token_y_mint: accounts.token_y_mint,
                oracle: accounts.oracle,
                host_fee_in,
                user,
                token_x_program: accounts.token_x_program,
                token_y_program: accounts.token_y_program,
                memo_program: accounts.memo_program,
                event_authority: accounts.event_authority,
                program: dlmm::ID,
            };
            instruction(
                accounts,
                args::SwapExactOut2 {
                    max_in_amount: limit,
                    out_amount: swap.amount,
                    remaining_accounts_info,
                },
                remaining_accounts,
            )
        } else {
            instruction(
                accounts,
                args::Swap2 {
                    amount_in: swap.amount,
                    min_amount_out: limit,
                    remaining_accounts_info,
                },
                remaining_accounts,
            )
        };
        (instruction, host_fee_in)
    }

    fn swap_bin_arrays(&self, swap: Swap) -> Vec<AccountMeta> {
        let pool = self.pool(&swap.lb_pair);
        let extension = self.bitmap_extension(swap.lb_pair);
        get_bin_array_pubkeys_for_swap(swap.lb_pair, &pool, extension.as_ref(), swap.swap_for_y, 8)
            .unwrap_or_default()
            .into_iter()
            .filter(|address| self.exists(address))
            .map(|address| AccountMeta::new(address, false))
            .collect()
    }

    /// Quotes the swap, sends it with the quote as its limit, and compares the
    /// quote with the event, the balances and the pool.
    pub fn check_swap(&mut self, swap: Swap) -> SwapQuote {
        let quote = self
            .quote(swap)
            .unwrap_or_else(|code| panic!("quote of {swap:?} failed with {code}"));
        let limit = if swap.exact_out {
            quote.included_transfer_fee_amount_in
        } else {
            quote.excluded_transfer_fee_amount_out
        };
        let (instruction, host_fee_in) = self.swap_instruction(swap, limit);

        let pool = self.pool(&swap.lb_pair);
        let user = self.payer.pubkey();
        let [input_mint, output_mint] = mints(&pool, swap.swap_for_y);
        let (reserve_in, reserve_out) = if swap.swap_for_y {
            (pool.reserve_x, pool.reserve_y)
        } else {
            (pool.reserve_y, pool.reserve_x)
        };
        let accounts = [
            self.ata(&user, &input_mint),
            self.ata(&user, &output_mint),
            reserve_in,
            reserve_out,
        ];
        let before = accounts.map(|account| self.balance(&account));

        let metadata = self
            .send(instruction.clone(), &[])
            .unwrap_or_else(|error| panic!("{swap:?} quoted {quote:?} failed: {error:?}"));

        let event = swap_event(&metadata);
        assert_eq!(event.start_bin_id, quote.start_bin_id);
        assert_eq!(event.end_bin_id, quote.end_bin_id);
        assert_eq!(event.swap_for_y, swap.swap_for_y);
        assert_eq!(event.fee_bps, quote.fee_bps);
        assert_eq!(
            [
                event.included_transfer_fee_amount_in,
                event.excluded_transfer_fee_amount_in,
                event.included_transfer_fee_amount_out,
                event.excluded_transfer_fee_amount_out,
                event.mm_fee,
                event.protocol_fee,
                event.limit_order_fee,
                event.host_fee,
            ],
            [
                quote.included_transfer_fee_amount_in,
                quote.excluded_transfer_fee_amount_in,
                quote.included_transfer_fee_amount_out,
                quote.excluded_transfer_fee_amount_out,
                quote.mm_fee,
                quote.protocol_fee,
                quote.limit_order_fee,
                quote.host_fee,
            ],
            "{swap:?}"
        );
        assert_eq!(event.fees_on_input, quote.fees_on_input);
        assert_eq!(event.fees_on_token_x, quote.fees_on_token_x);
        assert_eq!(
            quote.fee,
            event.mm_fee + event.protocol_fee + event.limit_order_fee + event.host_fee
        );

        let after = accounts.map(|account| self.balance(&account));
        let (host_from_in, host_from_out) = if quote.fees_on_input {
            (quote.host_fee, 0)
        } else {
            (0, quote.host_fee)
        };
        assert_eq!(
            [
                before[0] - after[0],
                after[1] - before[1],
                after[2] - before[2],
                before[3] - after[3],
            ],
            [
                quote.included_transfer_fee_amount_in,
                quote.excluded_transfer_fee_amount_out,
                quote.excluded_transfer_fee_amount_in - host_from_in,
                quote.included_transfer_fee_amount_out + host_from_out,
            ],
            "{swap:?}"
        );
        if let Some(host_fee_in) = host_fee_in {
            let mint = if quote.fees_on_input {
                input_mint
            } else {
                output_mint
            };
            let received = calculate_transfer_fee_excluded_amount(
                &self.data(&mint),
                self.clock().epoch,
                quote.host_fee,
            )
            .unwrap();
            assert_eq!(self.balance(&host_fee_in), received.amount);
        }

        let pool_after = self.pool(&swap.lb_pair);
        assert_eq!(pool_after.active_id, quote.end_bin_id);
        let protocol_fee = if quote.fees_on_token_x {
            pool_after.protocol_fee.amount_x - pool.protocol_fee.amount_x
        } else {
            pool_after.protocol_fee.amount_y - pool.protocol_fee.amount_y
        };
        assert_eq!(protocol_fee, quote.protocol_fee);

        quote
    }

    /// Both the quote and the swap fail with `error`.
    pub fn check_swap_error(&mut self, swap: Swap, error: impl Into<u32>) {
        let code = error.into();
        assert_eq!(self.quote(swap), Err(code), "{swap:?}");
        let limit = if swap.exact_out { u64::MAX / 8 } else { 0 };
        let (instruction, _) = self.swap_instruction(swap, limit);
        assert_eq!(
            self.send(instruction, &[]).unwrap_err(),
            TransactionError::InstructionError(1, InstructionError::Custom(code)),
            "{swap:?}"
        );
    }
}

pub fn instruction(
    accounts: impl ToAccountMetas,
    args: impl InstructionData,
    remaining_accounts: Vec<AccountMeta>,
) -> Instruction {
    let mut accounts = accounts.to_account_metas(None);
    accounts.extend(remaining_accounts);
    Instruction {
        program_id: dlmm::ID,
        accounts,
        data: args.data(),
    }
}

pub fn pool_params() -> CustomizableParams {
    CustomizableParams {
        active_id: 0,
        bin_step: 25,
        base_factor: 10_000,
        activation_type: 1,
        has_alpha_vault: false,
        activation_point: None,
        creator_pool_on_off_control: false,
        base_fee_power_factor: 0,
        concrete_function_type: 0,
        collect_fee_mode: 0,
        padding: [0; 60],
    }
}

pub fn mints(pool: &LbPair, swap_for_y: bool) -> [Pubkey; 2] {
    if swap_for_y {
        [pool.token_x_mint, pool.token_y_mint]
    } else {
        [pool.token_y_mint, pool.token_x_mint]
    }
}

pub fn bin_array_indexes(bin_ids: impl Iterator<Item = i32>) -> Vec<i32> {
    let mut indexes: Vec<_> = bin_ids
        .map(|bin_id| BinArray::bin_id_to_bin_array_index(bin_id).unwrap())
        .collect();
    indexes.sort_unstable();
    indexes.dedup();
    indexes
}

fn swap_event(metadata: &TransactionMetadata) -> Swap3Evt {
    use dlmm_commons::anchor_lang::{event::EVENT_IX_TAG_LE, AnchorDeserialize};

    metadata
        .inner_instructions
        .iter()
        .flatten()
        .find_map(|inner| {
            let data = inner.instruction.data.strip_prefix(EVENT_IX_TAG_LE)?;
            let mut data = data.strip_prefix(Swap3Evt::DISCRIMINATOR)?;
            Some(Swap3Evt::deserialize(&mut data).unwrap())
        })
        .expect("the swap emits Swap3Evt")
}

fn hook_pda(seed: &[u8], mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[seed, mint.as_ref()], &HOOK_PROGRAM).0
}
