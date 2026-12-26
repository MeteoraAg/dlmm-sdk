mod common;

use anchor_lang::{
    error::ErrorCode, prelude::*, solana_program::instruction::Instruction, InstructionData,
};
use common::*;
use cpi_example::{
    accounts,
    dlmm::{self, client, error::LbClmmError},
    instruction, CpiExampleError, TREASURY_SEED,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

struct Treasury {
    address: Pubkey,
    authority: Keypair,
    position: Pubkey,
    market: Market,
}

impl Treasury {
    /// A treasury with an empty position and `amount` of each token.
    fn new(mut market: Market, amount: u64) -> Self {
        let authority = market.funded_wallet(0);
        let (address, _) = Pubkey::find_program_address(
            &[TREASURY_SEED, authority.pubkey().as_ref()],
            &cpi_example::ID,
        );
        market.fund(&address, amount);

        let position = Keypair::new();
        let mut treasury = Self {
            address,
            authority,
            position: position.pubkey(),
            market,
        };
        let create_position = treasury.create_position();
        treasury
            .market
            .send(create_position, &[&treasury.authority, &position])
            .unwrap();
        treasury
    }

    fn create_position(&self) -> Instruction {
        Instruction {
            program_id: cpi_example::ID,
            accounts: accounts::CreatePosition {
                authority: self.authority.pubkey(),
                treasury: self.address,
                lb_pair: self.market.lb_pair,
                position: self.position,
                system_program: System::id(),
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            }
            .to_account_metas(None),
            data: instruction::CreatePosition {
                lower_bin_id: LOWER_BIN_ID,
                width: WIDTH,
            }
            .data(),
        }
    }

    fn manage_liquidity(
        &self,
        args: impl InstructionData,
        remaining_accounts: Vec<AccountMeta>,
    ) -> Instruction {
        let (token_x, token_y) = (self.market.token_x, self.market.token_y);
        let mut instruction = Instruction {
            program_id: cpi_example::ID,
            accounts: accounts::ManageLiquidity {
                authority: self.authority.pubkey(),
                treasury: self.address,
                treasury_token_x: token_x.account(&self.address),
                treasury_token_y: token_y.account(&self.address),
                lb_pair: self.market.lb_pair,
                position: self.position,
                bin_array_bitmap_extension: None,
                reserve_x: token_x.reserve,
                reserve_y: token_y.reserve,
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                memo_program: anchor_spl::memo::ID,
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            }
            .to_account_metas(None),
            data: args.data(),
        };
        instruction.accounts.extend(remaining_accounts);
        instruction
    }

    fn add_liquidity(&self, amount: u64, active_id: i32) -> Instruction {
        let (remaining_accounts_info, remaining_accounts) =
            self.market.liquidity_remaining_accounts();
        self.manage_liquidity(
            instruction::AddLiquidity {
                liquidity_parameter: liquidity(amount, active_id),
                remaining_accounts_info,
            },
            remaining_accounts,
        )
    }

    fn claim_fee(&self) -> Instruction {
        let (remaining_accounts_info, remaining_accounts) =
            self.market.liquidity_remaining_accounts();
        self.manage_liquidity(
            instruction::ClaimFee {
                remaining_accounts_info,
            },
            remaining_accounts,
        )
    }

    /// Removes all the liquidity.
    fn remove_liquidity(&self, minimum_amount_x: u64, minimum_amount_y: u64) -> Instruction {
        let (remaining_accounts_info, remaining_accounts) =
            self.market.liquidity_remaining_accounts();
        self.manage_liquidity(
            instruction::RemoveLiquidity {
                bps_to_remove: 10_000,
                minimum_amount_x,
                minimum_amount_y,
                remaining_accounts_info,
            },
            remaining_accounts,
        )
    }

    fn close_position(&self) -> Instruction {
        Instruction {
            program_id: cpi_example::ID,
            accounts: accounts::ClosePosition {
                authority: self.authority.pubkey(),
                treasury: self.address,
                position: self.position,
                dlmm_event_authority: event_authority(),
                dlmm_program: dlmm::ID,
            }
            .to_account_metas(None),
            data: instruction::ClosePosition {}.data(),
        }
    }

    fn withdraw(&self, token: &Token, amount: u64) -> Instruction {
        let mut instruction = Instruction {
            program_id: cpi_example::ID,
            accounts: accounts::Withdraw {
                authority: self.authority.pubkey(),
                treasury: self.address,
                treasury_token_account: token.account(&self.address),
                authority_token_account: token.account(&self.authority.pubkey()),
                mint: token.mint,
                token_program: token.program,
            }
            .to_account_metas(None),
            data: instruction::Withdraw { amount }.data(),
        };
        instruction.accounts.extend(token.hook_accounts());
        instruction
    }

    fn send(&mut self, instruction: Instruction) {
        self.market.send(instruction, &[&self.authority]).unwrap();
    }

    /// Swaps in both directions, so that the position earns fees in both tokens.
    fn earn_fees(&mut self) {
        let trader = self.market.funded_wallet(100 * TOKENS);
        let (token_x, token_y) = (self.market.token_x, self.market.token_y);
        for tokens in [(&token_x, &token_y), (&token_y, &token_x)] {
            let swap = self.market.swap(&trader.pubkey(), tokens, 50 * TOKENS, 0);
            self.market.send(swap, &[&trader]).unwrap();
        }
    }

    fn balances(&self) -> [u64; 2] {
        [self.market.token_x, self.market.token_y]
            .map(|token| self.market.balance(&token, &self.address))
    }
}

/// Adds, claims, removes, closes and withdraws until the treasury is empty.
fn manage_a_position(treasury: &mut Treasury) {
    treasury.send(treasury.add_liquidity(900 * TOKENS, 0));
    let added = treasury.balances();
    assert!(added
        .iter()
        .all(|amount| (100 * TOKENS..101 * TOKENS).contains(amount)));

    treasury.earn_fees();
    treasury.send(treasury.claim_fee());
    let claimed = treasury.balances();
    assert!(claimed[0] > added[0] && claimed[1] > added[1]);

    treasury.send(treasury.remove_liquidity(890 * TOKENS, 890 * TOKENS));
    let removed = treasury.balances();
    assert!(removed[0] >= claimed[0] + 890 * TOKENS && removed[1] >= claimed[1] + 890 * TOKENS);

    let authority = treasury.authority.pubkey();
    let lamports = treasury.market.svm.get_balance(&authority).unwrap();
    treasury.send(treasury.close_position());
    assert!(treasury.market.svm.get_balance(&authority).unwrap() > lamports);

    for (token, amount) in [treasury.market.token_x, treasury.market.token_y]
        .into_iter()
        .zip(removed)
    {
        treasury.send(treasury.withdraw(&token, amount));
        assert_eq!(treasury.market.balance(&token, &authority), amount);
    }
    assert_eq!(treasury.balances(), [0, 0]);
}

#[test]
fn manages_a_position_from_creation_to_close() {
    manage_a_position(&mut Treasury::new(Market::new(), 1_000 * TOKENS));
}

#[test]
fn manages_a_position_with_a_transfer_hook_mint() {
    let mut treasury = Treasury::new(Market::with_transfer_hook(), 1_000 * TOKENS);
    let token_x = treasury.market.token_x;
    let transfers = treasury.market.hook_count(&token_x);

    manage_a_position(&mut treasury);

    // Add, two swaps, claim, remove and withdraw each move token X once.
    assert_eq!(treasury.market.hook_count(&token_x), transfers + 6);
}

#[test]
fn liquidity_changes_fail_outside_the_limits() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    let add = treasury.add_liquidity(900 * TOKENS, 4);
    let failure = treasury
        .market
        .send(add, &[&treasury.authority])
        .unwrap_err();
    assert_custom_error(failure, LbClmmError::ExceededBinSlippageTolerance);

    treasury.send(treasury.add_liquidity(900 * TOKENS, 0));
    for (minimum_x, minimum_y) in [(901 * TOKENS, 0), (0, 901 * TOKENS)] {
        let remove = treasury.remove_liquidity(minimum_x, minimum_y);
        let failure = treasury
            .market
            .send(remove, &[&treasury.authority])
            .unwrap_err();
        assert_custom_error(failure, CpiExampleError::RemovedAmountBelowMinimum);
    }
}

#[test]
fn a_position_with_unclaimed_fees_cannot_be_closed() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    treasury.send(treasury.add_liquidity(900 * TOKENS, 0));
    treasury.earn_fees();
    treasury.send(treasury.remove_liquidity(0, 0));

    let close = treasury.close_position();
    let failure = treasury
        .market
        .send(close, &[&treasury.authority])
        .unwrap_err();
    assert_custom_error(failure, LbClmmError::NonEmptyPosition);

    treasury.send(treasury.claim_fee());
    treasury.send(treasury.close_position());
}

#[test]
fn only_the_authority_can_use_its_treasury() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    let intruder = treasury.market.funded_wallet(0);

    // `create_position` needs a position that does not exist yet, and its signature.
    let new_position = Keypair::new();
    let mut create_position = treasury.create_position();
    replace_account(
        &mut create_position,
        treasury.position,
        new_position.pubkey(),
    );

    for mut instruction in [
        create_position,
        treasury.add_liquidity(900 * TOKENS, 0),
        treasury.claim_fee(),
        treasury.remove_liquidity(0, 0),
        treasury.close_position(),
        treasury.withdraw(&treasury.market.token_x, TOKENS),
    ] {
        replace_account(
            &mut instruction,
            treasury.authority.pubkey(),
            intruder.pubkey(),
        );
        let mut signers = vec![&intruder];
        if instruction
            .accounts
            .iter()
            .any(|account| account.pubkey == new_position.pubkey())
        {
            signers.push(&new_position);
        }
        let failure = treasury.market.send(instruction, &signers).unwrap_err();
        assert_custom_error(failure, ErrorCode::ConstraintSeeds);
    }
}

#[test]
fn fees_and_liquidity_go_only_to_the_treasury() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    let other_wallet = treasury.market.funded_wallet(0).pubkey();
    let token_x = treasury.market.token_x;

    for mut instruction in [treasury.claim_fee(), treasury.remove_liquidity(0, 0)] {
        replace_account(
            &mut instruction,
            token_x.account(&treasury.address),
            token_x.account(&other_wallet),
        );
        let failure = treasury
            .market
            .send(instruction, &[&treasury.authority])
            .unwrap_err();

        assert_custom_error(failure, ErrorCode::ConstraintTokenOwner);
    }
}

#[test]
fn liquidity_cannot_go_into_a_position_the_treasury_only_operates() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    let provider = treasury.market.provider.insecure_clone();
    let set_operator = Instruction {
        program_id: dlmm::ID,
        accounts: client::accounts::UpdatePositionOperator {
            position: treasury.market.provider_position,
            owner: provider.pubkey(),
            event_authority: event_authority(),
            program: dlmm::ID,
        }
        .to_account_metas(None),
        data: client::args::UpdatePositionOperator {
            operator: treasury.address,
        }
        .data(),
    };
    treasury.market.send(set_operator, &[&provider]).unwrap();

    treasury.position = treasury.market.provider_position;
    let add = treasury.add_liquidity(900 * TOKENS, 0);
    let failure = treasury
        .market
        .send(add, &[&treasury.authority])
        .unwrap_err();

    assert_custom_error(failure, CpiExampleError::PositionNotOwnedByTreasury);
}
