// Each test file uses its own part of these helpers.
#![allow(dead_code)]

use anchor_lang::{
    prelude::*,
    solana_program::{instruction::Instruction, system_instruction},
    Discriminator, InstructionData,
};
use anchor_spl::{
    associated_token::{self, get_associated_token_address_with_program_id},
    token::spl_token,
    token_2022::spl_token_2022::{
        self,
        extension::{transfer_hook, ExtensionType},
        state::{Account as TokenAccount, Mint},
    },
};
use cpi_example::{
    accounts,
    dlmm::{
        self,
        accounts::{LbPair, PositionV2, TokenBadge},
        constants::{BIN_ARRAY, MAX_BIN_PER_ARRAY, ORACLE},
        types::{
            AccountsType, CustomizableParams, LiquidityParameterByStrategy, RemainingAccountsInfo,
            RemainingAccountsSlice, StrategyParameters, StrategyType,
        },
    },
    instruction,
};
use litesvm::{
    types::{FailedTransactionMetadata, TransactionMetadata},
    LiteSVM,
};
use litesvm_token::{get_spl_account, CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::{InstructionError, Transaction, TransactionError};

pub const TOKENS: u64 = 1_000_000;

pub const RENT_SYSVAR: Pubkey = pubkey!("SysvarRent111111111111111111111111111111111");

/// Positions cover bins -34 to 34, which lie in the bin arrays -1 and 0.
pub const LOWER_BIN_ID: i32 = -34;
pub const WIDTH: i32 = 69;

/// The base key of customizable permissionless pools, which the IDL does not list.
pub const CUSTOMIZABLE_POOL_BASE: Pubkey = pubkey!("MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1");

/// The program of `tests/fixtures/transfer_hook_counter.so`, which counts the transfers of a mint.
const HOOK_PROGRAM: Pubkey = pubkey!("abcSyangMHdGzUGKhBhKoQzSFdJKUdkPGf5cbXVHpEw");

/// A limit order pool with a price of 1, a bin step of 1% and a base fee of 1%, with liquidity from
/// a third party. Token X is a Token 2022 mint, token Y an SPL Token mint.
pub struct Market {
    pub svm: LiteSVM,
    pub lb_pair: Pubkey,
    pub token_x: Token,
    pub token_y: Token,
    minter: Keypair,
}

#[derive(Clone, Copy)]
pub struct Token {
    pub mint: Pubkey,
    pub program: Pubkey,
    pub reserve: Pubkey,
    pub has_hook: bool,
}

impl Token {
    pub fn new(lb_pair: &Pubkey, mint: Pubkey, program: Pubkey, has_hook: bool) -> Self {
        Self {
            mint,
            program,
            reserve: dlmm_pda(&[lb_pair.as_ref(), mint.as_ref()]),
            has_hook,
        }
    }

    /// The owner's associated token account.
    pub fn account(&self, owner: &Pubkey) -> Pubkey {
        get_associated_token_address_with_program_id(owner, &self.mint, &self.program)
    }

    /// The accounts a transfer of the mint needs for its hook. Empty without a hook.
    pub fn hook_accounts(&self) -> Vec<AccountMeta> {
        if !self.has_hook {
            return Vec::new();
        }
        vec![
            AccountMeta::new_readonly(extra_account_meta_list(&self.mint), false),
            AccountMeta::new(hook_counter(&self.mint), false),
            AccountMeta::new_readonly(HOOK_PROGRAM, false),
        ]
    }
}

impl Market {
    pub fn new() -> Self {
        Self::create(false)
    }

    /// Token X has a transfer hook.
    pub fn with_transfer_hook() -> Self {
        Self::create(true)
    }

    fn create(has_hook: bool) -> Self {
        let mut svm = LiteSVM::new();
        let example = env!("CARGO_MANIFEST_DIR");
        svm.add_program_from_file(
            cpi_example::ID,
            format!("{example}/target/deploy/cpi_example.so"),
        )
        .expect("run `cargo build-sbf --arch v3` first");
        for (program, name) in [
            (dlmm::ID, "lb_clmm"),
            (HOOK_PROGRAM, "transfer_hook_counter"),
        ] {
            svm.add_program_from_file(program, format!("{example}/../../tests/fixtures/{name}.so"))
                .unwrap();
        }

        let minter = Keypair::new();
        svm.airdrop(&minter.pubkey(), 10_000_000_000).unwrap();
        let mint_x = if has_hook {
            create_hook_mint(&mut svm, &minter)
        } else {
            create_mint(&mut svm, &minter, spl_token_2022::ID)
        };
        let mint_y = create_mint(&mut svm, &minter, spl_token::ID);

        let lb_pair = customizable_pool_address(&mint_x, &mint_y);
        let mut market = Self {
            svm,
            lb_pair,
            token_x: Token::new(&lb_pair, mint_x, spl_token_2022::ID, has_hook),
            token_y: Token::new(&lb_pair, mint_y, spl_token::ID, false),
            minter,
        };

        let creator = market.funded_wallet(TOKENS);
        // DLMM takes a mint with a transfer hook only when Meteora has issued a token badge for
        // it, so the test writes the badge account itself.
        let token_badge_x = has_hook.then(|| market.set_token_badge(&mint_x));
        let initialize_pool =
            market.initialize_pool(&creator.pubkey(), token_badge_x, pool_params());
        market.send(initialize_pool, &[&creator]).unwrap();
        for index in [-1, 0] {
            let initialize_bin_array = market.initialize_bin_array(&creator.pubkey(), index);
            market.send(initialize_bin_array, &[&creator]).unwrap();
        }

        let provider = market.funded_wallet(1_000 * TOKENS);
        market.open_position(&provider, 1_000 * TOKENS);

        // Liquidity can be removed from the slot after the pool starts.
        market.next_slot();
        market
    }

    /// Creates a second pool, of a new mint and token Y, and makes it the market's pool.
    pub fn open_pool(&mut self, creator: &Keypair, params: CustomizableParams) {
        let mint_x = self.create_mint(spl_token::ID);
        let lb_pair = customizable_pool_address(&mint_x, &self.token_y.mint);
        self.lb_pair = lb_pair;
        self.token_x = Token::new(&lb_pair, mint_x, spl_token::ID, false);
        self.token_y = Token::new(&lb_pair, self.token_y.mint, self.token_y.program, false);
        self.fund(&self.token_x.clone(), &creator.pubkey(), TOKENS);
        let initialize_pool = self.initialize_pool(&creator.pubkey(), None, params);
        self.send(initialize_pool, &[creator]).unwrap();
    }

    pub fn next_slot(&mut self) {
        let slot = self.svm.get_sysvar::<Clock>().slot;
        self.svm.warp_to_slot(slot + 1);
    }

    /// Creates the customizable pool of the market's mints.
    pub fn initialize_pool(
        &self,
        creator: &Pubkey,
        token_badge_x: Option<Pubkey>,
        params: CustomizableParams,
    ) -> Instruction {
        let (token_x, token_y) = (self.token_x, self.token_y);
        cpi(
            accounts::InitializeCustomizablePermissionlessLbPair2 {
                lb_pair: self.lb_pair,
                bin_array_bitmap_extension: None,
                token_mint_x: token_x.mint,
                token_mint_y: token_y.mint,
                reserve_x: token_x.reserve,
                reserve_y: token_y.reserve,
                oracle: self.oracle(),
                user_token_x: token_x.account(creator),
                funder: *creator,
                token_badge_x,
                token_badge_y: None,
                token_program_x: token_x.program,
                token_program_y: token_y.program,
                system_program: System::id(),
                user_token_y: token_y.account(creator),
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            },
            instruction::InitializeCustomizablePermissionlessLbPair2 { params },
            Vec::new(),
        )
    }

    pub fn initialize_bin_array(&self, funder: &Pubkey, index: i64) -> Instruction {
        cpi(
            accounts::InitializeBinArray {
                lb_pair: self.lb_pair,
                bin_array: self.bin_array(index),
                funder: *funder,
                system_program: System::id(),
                dlmm_program: dlmm::ID,
            },
            instruction::InitializeBinArray { index },
            Vec::new(),
        )
    }

    /// An empty position over `LOWER_BIN_ID` and `WIDTH` bins.
    pub fn create_position(&mut self, owner: &Keypair) -> Pubkey {
        let position = Keypair::new();
        let initialize_position = cpi(
            accounts::InitializePosition2 {
                payer: owner.pubkey(),
                position: position.pubkey(),
                lb_pair: self.lb_pair,
                owner: owner.pubkey(),
                system_program: System::id(),
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            },
            instruction::InitializePosition2 {
                lower_bin_id: LOWER_BIN_ID,
                width: WIDTH,
            },
            Vec::new(),
        );
        self.send(initialize_position, &[owner, &position]).unwrap();
        position.pubkey()
    }

    /// A position with `amount` of each token.
    pub fn open_position(&mut self, owner: &Keypair, amount: u64) -> Pubkey {
        let position = self.create_position(owner);
        let add_liquidity = self.add_liquidity(&owner.pubkey(), &position, amount, 0);
        self.send(add_liquidity, &[owner]).unwrap();
        position
    }

    pub fn add_liquidity(
        &self,
        sender: &Pubkey,
        position: &Pubkey,
        amount: u64,
        active_id: i32,
    ) -> Instruction {
        let (remaining_accounts_info, remaining_accounts) = self.liquidity_remaining_accounts();
        cpi(
            self.add_liquidity_accounts(sender, position),
            instruction::AddLiquidityByStrategy2 {
                liquidity_parameter: liquidity(amount, active_id),
                remaining_accounts_info,
            },
            remaining_accounts,
        )
    }

    /// `add_liquidity2` and `add_liquidity_by_weight2` take these accounts too, in this order.
    pub fn add_liquidity_accounts(
        &self,
        sender: &Pubkey,
        position: &Pubkey,
    ) -> accounts::AddLiquidityByStrategy2 {
        let (token_x, token_y) = (self.token_x, self.token_y);
        accounts::AddLiquidityByStrategy2 {
            position: *position,
            lb_pair: self.lb_pair,
            bin_array_bitmap_extension: None,
            user_token_x: token_x.account(sender),
            user_token_y: token_y.account(sender),
            reserve_x: token_x.reserve,
            reserve_y: token_y.reserve,
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            sender: *sender,
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        }
    }

    /// `remove_liquidity2` takes these accounts too, in this order.
    pub fn remove_liquidity_accounts(
        &self,
        sender: &Pubkey,
        position: &Pubkey,
    ) -> accounts::RemoveLiquidityByRange2 {
        let (token_x, token_y) = (self.token_x, self.token_y);
        accounts::RemoveLiquidityByRange2 {
            position: *position,
            lb_pair: self.lb_pair,
            bin_array_bitmap_extension: None,
            user_token_x: token_x.account(sender),
            user_token_y: token_y.account(sender),
            reserve_x: token_x.reserve,
            reserve_y: token_y.reserve,
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            sender: *sender,
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: anchor_spl::memo::ID,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        }
    }

    pub fn close_position(&self, sender: &Pubkey, position: &Pubkey) -> Instruction {
        cpi(
            accounts::ClosePosition2 {
                position: *position,
                sender: *sender,
                rent_receiver: *sender,
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            },
            instruction::ClosePosition2 {},
            Vec::new(),
        )
    }

    /// The accounts of `swap2`, which `swap_exact_out2` and `swap_with_price_impact2` take too, in
    /// this order, and the remaining accounts of the route.
    pub fn swap_accounts(
        &self,
        user: &Pubkey,
        (input, output): (&Token, &Token),
    ) -> (accounts::Swap2, RemainingAccountsInfo, Vec<AccountMeta>) {
        // The bin arrays of the route, starting at the active bin and following the price.
        let active_index = i64::from(self.pool().active_id).div_euclid(MAX_BIN_PER_ARRAY as i64);
        let step = if input.mint == self.token_x.mint {
            -1
        } else {
            1
        };
        let (remaining_accounts_info, mut remaining_accounts) = self.transfer_hook_accounts();
        remaining_accounts.extend(
            [active_index, active_index + step]
                .into_iter()
                .filter(|index| self.svm.get_account(&self.bin_array(*index)).is_some())
                .map(|index| AccountMeta::new(self.bin_array(index), false)),
        );

        let accounts = accounts::Swap2 {
            lb_pair: self.lb_pair,
            bin_array_bitmap_extension: None,
            reserve_x: self.token_x.reserve,
            reserve_y: self.token_y.reserve,
            user_token_in: input.account(user),
            user_token_out: output.account(user),
            token_x_mint: self.token_x.mint,
            token_y_mint: self.token_y.mint,
            oracle: self.oracle(),
            host_fee_in: None,
            user: *user,
            token_x_program: self.token_x.program,
            token_y_program: self.token_y.program,
            memo_program: anchor_spl::memo::ID,
            dlmm_event_authority: event_authority(),
            dlmm_program: dlmm::ID,
        };
        (accounts, remaining_accounts_info, remaining_accounts)
    }

    pub fn swap(
        &self,
        user: &Pubkey,
        tokens: (&Token, &Token),
        amount_in: u64,
        min_amount_out: u64,
    ) -> Instruction {
        let (accounts, remaining_accounts_info, remaining_accounts) =
            self.swap_accounts(user, tokens);
        cpi(
            accounts,
            instruction::Swap2 {
                amount_in,
                min_amount_out,
                remaining_accounts_info,
            },
            remaining_accounts,
        )
    }

    /// Swaps in both directions, so that positions earn fees in both tokens.
    pub fn trade(&mut self) {
        let trader = self.funded_wallet(100 * TOKENS);
        let (token_x, token_y) = (self.token_x, self.token_y);
        for tokens in [(&token_x, &token_y), (&token_y, &token_x)] {
            let swap = self.swap(&trader.pubkey(), tokens, 50 * TOKENS, 0);
            self.send(swap, &[&trader]).unwrap();
        }
    }

    fn set_token_badge(&mut self, mint: &Pubkey) -> Pubkey {
        let address = dlmm_pda(&[b"token_badge", mint.as_ref()]);
        let data = [TokenBadge::DISCRIMINATOR, mint.as_ref(), &[0; 128]].concat();
        self.set_dlmm_account(address, data);
        address
    }

    /// Writes an account that only an operator of DLMM can create.
    pub fn set_dlmm_account(&mut self, address: Pubkey, data: Vec<u8>) {
        let mut account = self.svm.get_account(&self.lb_pair).unwrap_or_default();
        account.lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        account.data = data;
        account.owner = dlmm::ID;
        self.svm.set_account(address, account).unwrap();
    }

    /// A wallet with SOL and `amount` of each token.
    pub fn funded_wallet(&mut self, amount: u64) -> Keypair {
        let wallet = Keypair::new();
        self.svm.airdrop(&wallet.pubkey(), 1_000_000_000).unwrap();
        for token in [self.token_x, self.token_y] {
            self.fund(&token, &wallet.pubkey(), amount);
        }
        wallet
    }

    /// Creates the owner's token account with `amount` of the token.
    pub fn fund(&mut self, token: &Token, owner: &Pubkey, amount: u64) {
        let account = CreateAssociatedTokenAccount::new(&mut self.svm, &self.minter, &token.mint)
            .owner(owner)
            .token_program_id(&token.program)
            .send()
            .unwrap();
        MintTo::new(&mut self.svm, &self.minter, &token.mint, &account, amount)
            .token_program_id(&token.program)
            .send()
            .unwrap();
    }

    /// A new SPL Token or Token 2022 mint.
    pub fn create_mint(&mut self, program: Pubkey) -> Pubkey {
        create_mint(&mut self.svm, &self.minter, program)
    }

    pub fn balance(&self, token: &Token, owner: &Pubkey) -> u64 {
        get_spl_account::<TokenAccount>(&self.svm, &token.account(owner))
            .unwrap()
            .amount
    }

    /// The owner's balances of token X and token Y.
    pub fn balances(&self, owner: &Pubkey) -> [u64; 2] {
        [self.token_x, self.token_y].map(|token| self.balance(&token, owner))
    }

    /// The state of a DLMM account.
    pub fn read<T: bytemuck::Pod + Discriminator>(&self, address: &Pubkey) -> T {
        let data = self.svm.get_account(address).unwrap().data;
        assert_eq!(&data[..8], T::DISCRIMINATOR);
        bytemuck::pod_read_unaligned(&data[8..8 + size_of::<T>()])
    }

    pub fn pool(&self) -> LbPair {
        self.read(&self.lb_pair)
    }

    /// The liquidity share of the position in the bin.
    pub fn share(&self, position: &Pubkey, bin_id: i32) -> u128 {
        let position: PositionV2 = self.read(position);
        position.liquidity_shares[(bin_id - position.lower_bin_id) as usize]
    }

    pub fn exists(&self, address: &Pubkey) -> bool {
        self.svm
            .get_account(address)
            .is_some_and(|account| account.lamports > 0)
    }

    /// How many transfers the hook of the mint has seen.
    pub fn hook_count(&self, token: &Token) -> u32 {
        let counter = self.svm.get_account(&hook_counter(&token.mint)).unwrap();
        u32::from_le_bytes(counter.data[8..12].try_into().unwrap())
    }

    pub fn oracle(&self) -> Pubkey {
        dlmm_pda(&[ORACLE, self.lb_pair.as_ref()])
    }

    pub fn bin_array(&self, index: i64) -> Pubkey {
        dlmm_pda(&[BIN_ARRAY, self.lb_pair.as_ref(), &index.to_le_bytes()])
    }

    /// The hook accounts of both mints and the slices that describe them.
    pub fn transfer_hook_accounts(&self) -> (RemainingAccountsInfo, Vec<AccountMeta>) {
        let mut slices = Vec::new();
        let mut accounts = Vec::new();
        for (token, accounts_type) in [
            (self.token_x, AccountsType::TransferHookX),
            (self.token_y, AccountsType::TransferHookY),
        ] {
            let hook_accounts = token.hook_accounts();
            if !hook_accounts.is_empty() {
                slices.push(RemainingAccountsSlice {
                    accounts_type,
                    length: hook_accounts.len() as u8,
                });
                accounts.extend(hook_accounts);
            }
        }
        (RemainingAccountsInfo { slices }, accounts)
    }

    /// The remaining accounts of the instructions that work on a position.
    pub fn liquidity_remaining_accounts(&self) -> (RemainingAccountsInfo, Vec<AccountMeta>) {
        let (info, mut accounts) = self.transfer_hook_accounts();
        accounts.extend([-1, 0].map(|index| AccountMeta::new(self.bin_array(index), false)));
        (info, accounts)
    }

    /// Sends the instruction after a compute unit limit. The first signer pays the fee.
    pub fn send(
        &mut self,
        instruction: Instruction,
        signers: &[&Keypair],
    ) -> std::result::Result<TransactionMetadata, Box<FailedTransactionMetadata>> {
        send(&mut self.svm, &[instruction], signers)
    }
}

/// An instruction of the example.
pub fn cpi(
    accounts: impl ToAccountMetas,
    args: impl InstructionData,
    remaining_accounts: Vec<AccountMeta>,
) -> Instruction {
    let mut instruction = Instruction {
        program_id: cpi_example::ID,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    };
    instruction.accounts.extend(remaining_accounts);
    instruction
}

pub fn pool_params() -> CustomizableParams {
    CustomizableParams {
        active_id: 0,
        bin_step: 100,
        base_factor: 10_000,
        activation_type: 0,
        has_alpha_vault: false,
        activation_point: None,
        creator_pool_on_off_control: false,
        base_fee_power_factor: 0,
        concrete_function_type: 0,
        collect_fee_mode: 0,
        padding: [0; 60],
    }
}

fn customizable_pool_address(mint_x: &Pubkey, mint_y: &Pubkey) -> Pubkey {
    dlmm_pda(&[
        CUSTOMIZABLE_POOL_BASE.as_ref(),
        mint_x.min(mint_y).as_ref(),
        mint_x.max(mint_y).as_ref(),
    ])
}

/// Deposits `amount` of each token evenly over the position, quoted at `active_id`.
pub fn liquidity(amount: u64, active_id: i32) -> LiquidityParameterByStrategy {
    LiquidityParameterByStrategy {
        amount_x: amount,
        amount_y: amount,
        active_id,
        max_active_bin_slippage: 3,
        strategy_parameters: StrategyParameters {
            min_bin_id: LOWER_BIN_ID,
            max_bin_id: LOWER_BIN_ID + WIDTH - 1,
            strategy_type: StrategyType::SpotImBalanced,
            parameteres: [0; 64],
        },
    }
}

pub fn event_authority() -> Pubkey {
    dlmm_pda(&[b"__event_authority"])
}

pub fn dlmm_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &dlmm::ID).0
}

fn extra_account_meta_list(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"extra-account-metas", mint.as_ref()], &HOOK_PROGRAM).0
}

fn hook_counter(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"counter", mint.as_ref()], &HOOK_PROGRAM).0
}

fn create_mint(svm: &mut LiteSVM, minter: &Keypair, program: Pubkey) -> Pubkey {
    CreateMint::new(svm, minter)
        .decimals(6)
        .token_program_id(&program)
        .send()
        .unwrap()
}

/// A Token 2022 mint that calls the hook program on every transfer.
fn create_hook_mint(svm: &mut LiteSVM, minter: &Keypair) -> Pubkey {
    let mint = Keypair::new();
    let space =
        ExtensionType::try_calculate_account_len::<Mint>(&[ExtensionType::TransferHook]).unwrap();
    let create = [
        system_instruction::create_account(
            &minter.pubkey(),
            &mint.pubkey(),
            svm.minimum_balance_for_rent_exemption(space),
            space as u64,
            &spl_token_2022::ID,
        ),
        transfer_hook::instruction::initialize(
            &spl_token_2022::ID,
            &mint.pubkey(),
            Some(minter.pubkey()),
            Some(HOOK_PROGRAM),
        )
        .unwrap(),
        spl_token_2022::instruction::initialize_mint2(
            &spl_token_2022::ID,
            &mint.pubkey(),
            &minter.pubkey(),
            None,
            6,
        )
        .unwrap(),
    ];
    send(svm, &create, &[minter, &mint]).unwrap();

    let initialize_hook = Instruction {
        program_id: HOOK_PROGRAM,
        accounts: vec![
            AccountMeta::new(minter.pubkey(), true),
            AccountMeta::new(extra_account_meta_list(&mint.pubkey()), false),
            AccountMeta::new_readonly(mint.pubkey(), false),
            AccountMeta::new(hook_counter(&mint.pubkey()), false),
            AccountMeta::new_readonly(spl_token_2022::ID, false),
            AccountMeta::new_readonly(associated_token::ID, false),
            AccountMeta::new_readonly(System::id(), false),
        ],
        data: vec![92, 197, 174, 197, 41, 124, 19, 3],
    };
    send(svm, &[initialize_hook], &[minter]).unwrap();

    mint.pubkey()
}

fn send(
    svm: &mut LiteSVM,
    instructions: &[Instruction],
    signers: &[&Keypair],
) -> std::result::Result<TransactionMetadata, Box<FailedTransactionMetadata>> {
    svm.expire_blockhash();
    // Creating a bin array takes more than the default compute unit limit.
    let limit = ComputeBudgetInstruction::set_compute_unit_limit(1_400_000);
    let transaction = Transaction::new_signed_with_payer(
        &[&[limit], instructions].concat(),
        Some(&signers[0].pubkey()),
        signers,
        svm.latest_blockhash(),
    );
    svm.send_transaction(transaction).map_err(Box::new)
}

pub fn replace_account(instruction: &mut Instruction, from: Pubkey, to: Pubkey) {
    for account in &mut instruction.accounts {
        if account.pubkey == from {
            account.pubkey = to;
        }
    }
}

pub fn assert_custom_error(failure: Box<FailedTransactionMetadata>, error: impl Into<u32>) {
    assert_eq!(
        failure.err,
        TransactionError::InstructionError(1, InstructionError::Custom(error.into())),
        "{:#?}",
        failure.meta.logs,
    );
}
