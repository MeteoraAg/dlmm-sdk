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
use cpi_example::dlmm::{
    self,
    accounts::{LbPair, TokenBadge},
    client::{accounts, args},
    constants::{BIN_ARRAY, MAX_BIN_PER_ARRAY, ORACLE},
    types::{
        AccountsType, CustomizableParams, LiquidityParameterByStrategy, RemainingAccountsInfo,
        RemainingAccountsSlice, StrategyParameters, StrategyType,
    },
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

/// Positions cover bins -34 to 34, which lie in the bin arrays -1 and 0.
pub const LOWER_BIN_ID: i32 = -34;
pub const WIDTH: i32 = 69;

/// The base key of customizable permissionless pools, which the IDL does not list.
const CUSTOMIZABLE_POOL_BASE: Pubkey = pubkey!("MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1");

/// The program of `artifacts/transfer_hook_counter.so`, which counts the transfers of a mint.
const HOOK_PROGRAM: Pubkey = pubkey!("abcSyangMHdGzUGKhBhKoQzSFdJKUdkPGf5cbXVHpEw");

/// A pool with a price of 1, a bin step of 1% and a base fee of 1%, with liquidity from a third
/// party. Token X is a Token 2022 mint, token Y an SPL Token mint.
pub struct Market {
    pub svm: LiteSVM,
    pub lb_pair: Pubkey,
    pub token_x: Token,
    pub token_y: Token,
    /// The third party and its position.
    pub provider: Keypair,
    pub provider_position: Pubkey,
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
        .expect("run `cargo build-sbf` first");
        for (program, name) in [
            (dlmm::ID, "lb_clmm"),
            (HOOK_PROGRAM, "transfer_hook_counter"),
        ] {
            svm.add_program_from_file(program, format!("{example}/../../artifacts/{name}.so"))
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

        let lb_pair = dlmm_pda(&[
            CUSTOMIZABLE_POOL_BASE.as_ref(),
            mint_x.min(mint_y).as_ref(),
            mint_x.max(mint_y).as_ref(),
        ]);
        let token = |mint: Pubkey, program: Pubkey, has_hook: bool| Token {
            mint,
            program,
            reserve: dlmm_pda(&[lb_pair.as_ref(), mint.as_ref()]),
            has_hook,
        };

        let mut market = Self {
            svm,
            lb_pair,
            token_x: token(mint_x, spl_token_2022::ID, has_hook),
            token_y: token(mint_y, spl_token::ID, false),
            provider: Keypair::new(),
            provider_position: Pubkey::default(),
            minter,
        };
        market.initialize_pool();
        market.provide_liquidity();
        // Liquidity can be removed from the slot after the pool starts.
        let slot = market.svm.get_sysvar::<Clock>().slot;
        market.svm.warp_to_slot(slot + 1);
        market
    }

    fn initialize_pool(&mut self) {
        let creator = self.funded_wallet(TOKENS);
        let (token_x, token_y) = (self.token_x, self.token_y);

        // DLMM takes a mint with a transfer hook only when Meteora has issued a token badge for
        // it, so the test writes the badge account itself.
        let token_badge_x = token_x
            .has_hook
            .then(|| self.set_token_badge(&token_x.mint));

        let instruction = Instruction {
            program_id: dlmm::ID,
            accounts: accounts::InitializeCustomizablePermissionlessLbPair2 {
                lb_pair: self.lb_pair,
                bin_array_bitmap_extension: None,
                token_mint_x: token_x.mint,
                token_mint_y: token_y.mint,
                reserve_x: token_x.reserve,
                reserve_y: token_y.reserve,
                oracle: self.oracle(),
                user_token_x: token_x.account(&creator.pubkey()),
                funder: creator.pubkey(),
                token_badge_x,
                token_badge_y: None,
                token_program_x: token_x.program,
                token_program_y: token_y.program,
                system_program: System::id(),
                user_token_y: token_y.account(&creator.pubkey()),
                event_authority: event_authority(),
                program: dlmm::ID,
            }
            .to_account_metas(None),
            data: args::InitializeCustomizablePermissionlessLbPair2 {
                params: CustomizableParams {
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
                },
            }
            .data(),
        };
        self.send(instruction, &[&creator]).unwrap();

        for index in [-1, 0] {
            let instruction = Instruction {
                program_id: dlmm::ID,
                accounts: accounts::InitializeBinArray {
                    lb_pair: self.lb_pair,
                    bin_array: self.bin_array(index),
                    funder: creator.pubkey(),
                    system_program: System::id(),
                }
                .to_account_metas(None),
                data: args::InitializeBinArray { index }.data(),
            };
            self.send(instruction, &[&creator]).unwrap();
        }
    }

    fn provide_liquidity(&mut self) {
        let provider = self.funded_wallet(1_000 * TOKENS);
        let position = Keypair::new();
        let (token_x, token_y) = (self.token_x, self.token_y);

        let initialize_position = Instruction {
            program_id: dlmm::ID,
            accounts: accounts::InitializePosition2 {
                payer: provider.pubkey(),
                position: position.pubkey(),
                lb_pair: self.lb_pair,
                owner: provider.pubkey(),
                system_program: System::id(),
                event_authority: event_authority(),
                program: dlmm::ID,
            }
            .to_account_metas(None),
            data: args::InitializePosition2 {
                lower_bin_id: LOWER_BIN_ID,
                width: WIDTH,
            }
            .data(),
        };
        self.send(initialize_position, &[&provider, &position])
            .unwrap();

        let (remaining_accounts_info, remaining_accounts) = self.liquidity_remaining_accounts();
        let mut add_liquidity = Instruction {
            program_id: dlmm::ID,
            accounts: accounts::AddLiquidityByStrategy2 {
                position: position.pubkey(),
                lb_pair: self.lb_pair,
                bin_array_bitmap_extension: None,
                user_token_x: token_x.account(&provider.pubkey()),
                user_token_y: token_y.account(&provider.pubkey()),
                reserve_x: token_x.reserve,
                reserve_y: token_y.reserve,
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                sender: provider.pubkey(),
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                event_authority: event_authority(),
                program: dlmm::ID,
            }
            .to_account_metas(None),
            data: args::AddLiquidityByStrategy2 {
                liquidity_parameter: liquidity(1_000 * TOKENS, 0),
                remaining_accounts_info,
            }
            .data(),
        };
        add_liquidity.accounts.extend(remaining_accounts);
        self.send(add_liquidity, &[&provider]).unwrap();

        self.provider_position = position.pubkey();
        self.provider = provider;
    }

    fn set_token_badge(&mut self, mint: &Pubkey) -> Pubkey {
        let address = dlmm_pda(&[b"token_badge", mint.as_ref()]);
        let mut account = self.svm.get_account(&self.lb_pair).unwrap_or_default();
        account.data = [TokenBadge::DISCRIMINATOR, mint.as_ref(), &[0; 128]].concat();
        account.lamports = self
            .svm
            .minimum_balance_for_rent_exemption(account.data.len());
        account.owner = dlmm::ID;
        self.svm.set_account(address, account).unwrap();
        address
    }

    /// A wallet with SOL and `amount` of each token.
    pub fn funded_wallet(&mut self, amount: u64) -> Keypair {
        let wallet = Keypair::new();
        self.svm.airdrop(&wallet.pubkey(), 1_000_000_000).unwrap();
        self.fund(&wallet.pubkey(), amount);
        wallet
    }

    /// Creates the owner's token accounts with `amount` of each token.
    pub fn fund(&mut self, owner: &Pubkey, amount: u64) {
        for token in [self.token_x, self.token_y] {
            let account =
                CreateAssociatedTokenAccount::new(&mut self.svm, &self.minter, &token.mint)
                    .owner(owner)
                    .token_program_id(&token.program)
                    .send()
                    .unwrap();
            MintTo::new(&mut self.svm, &self.minter, &token.mint, &account, amount)
                .token_program_id(&token.program)
                .send()
                .unwrap();
        }
    }

    pub fn balance(&self, token: &Token, owner: &Pubkey) -> u64 {
        get_spl_account::<TokenAccount>(&self.svm, &token.account(owner))
            .unwrap()
            .amount
    }

    /// How many transfers the hook of the mint has seen.
    pub fn hook_count(&self, token: &Token) -> u32 {
        let counter = self.svm.get_account(&hook_counter(&token.mint)).unwrap();
        u32::from_le_bytes(counter.data[8..12].try_into().unwrap())
    }

    pub fn oracle(&self) -> Pubkey {
        dlmm_pda(&[ORACLE, self.lb_pair.as_ref()])
    }

    fn bin_array(&self, index: i64) -> Pubkey {
        dlmm_pda(&[BIN_ARRAY, self.lb_pair.as_ref(), &index.to_le_bytes()])
    }

    /// The hook accounts of both mints and the slices that describe them.
    fn transfer_hook_accounts(&self) -> (RemainingAccountsInfo, Vec<AccountMeta>) {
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

    pub fn swap(
        &self,
        user: &Pubkey,
        (input, output): (&Token, &Token),
        amount_in: u64,
        minimum_amount_out: u64,
    ) -> Instruction {
        // The bin arrays of the route, starting at the active bin and following the price.
        let data = self.svm.get_account(&self.lb_pair).unwrap().data;
        let active_id = bytemuck::pod_read_unaligned::<LbPair>(&data[8..]).active_id;
        let active_index = i64::from(active_id).div_euclid(MAX_BIN_PER_ARRAY as i64);
        let step = if input.mint == self.token_x.mint {
            -1
        } else {
            1
        };

        let (remaining_accounts_info, mut remaining_accounts) = self.transfer_hook_accounts();
        remaining_accounts.extend(
            [active_index, active_index + step]
                .map(|index| self.bin_array(index))
                .into_iter()
                .filter(|bin_array| self.svm.get_account(bin_array).is_some())
                .map(|bin_array| AccountMeta::new(bin_array, false)),
        );

        let mut instruction = Instruction {
            program_id: cpi_example::ID,
            accounts: cpi_example::accounts::Swap {
                user: *user,
                user_token_in: input.account(user),
                user_token_out: output.account(user),
                lb_pair: self.lb_pair,
                bin_array_bitmap_extension: None,
                reserve_x: self.token_x.reserve,
                reserve_y: self.token_y.reserve,
                token_x_mint: self.token_x.mint,
                token_y_mint: self.token_y.mint,
                oracle: self.oracle(),
                token_x_program: self.token_x.program,
                token_y_program: self.token_y.program,
                memo_program: anchor_spl::memo::ID,
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            }
            .to_account_metas(None),
            data: cpi_example::instruction::Swap {
                amount_in,
                minimum_amount_out,
                remaining_accounts_info,
            }
            .data(),
        };
        instruction.accounts.extend(remaining_accounts);
        instruction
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

fn dlmm_pda(seeds: &[&[u8]]) -> Pubkey {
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
