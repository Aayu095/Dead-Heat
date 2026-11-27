use {
    anchor_lang::{
        prelude::Pubkey, solana_program::instruction::Instruction, system_program,
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

use dead_heat::{Bet, Race, RaceState, BET_SEED, RACE_SEED};

const LAMPORTS_PER_SOL: u64 = 1_000_000_000;

fn send_tx(
    svm: &mut LiteSVM,
    fee_payer: &Keypair,
    instruction: Instruction,
    signers: &[&Keypair],
) -> Result<(), Box<dyn std::fmt::Debug>> {
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(
        &[instruction],
        Some(&fee_payer.pubkey()),
        &blockhash,
    );
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers)
        .expect("tx signing failed");
    svm.send_transaction(tx).map(|_| ()).map_err(|e| {
        let boxed: Box<dyn std::fmt::Debug> = Box::new(e);
        boxed
    })
}

fn race_pda(program_id: &Pubkey, race_id: u64) -> Pubkey {
    Pubkey::find_program_address(&[RACE_SEED, &race_id.to_le_bytes()], program_id).0
}

fn bet_pda(program_id: &Pubkey, race: &Pubkey, bettor: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[BET_SEED, race.as_ref(), bettor.as_ref()], program_id).0
}

fn load_race(svm: &LiteSVM, race: &Pubkey) -> Race {
    let account = svm.get_account(race).expect("race account missing");
    Race::try_deserialize(&mut &account.data[..]).expect("race deserialize failed")
}

#[test]
fn initialize_and_place_bet() {
    let program_id = dead_heat::id();
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!("../../../target/deploy/dead_heat.so");
    svm.add_program(program_id, bytes).unwrap();
    svm.airdrop(&payer.pubkey(), 2 * LAMPORTS_PER_SOL).unwrap();

    // --- initialize_race(1, no betting window) ---
    let race_id: u64 = 1;
    let race = race_pda(&program_id, race_id);
    let init_ix = Instruction::new_with_bytes(
        program_id,
        &dead_heat::instruction::InitializeRace {
            race_id,
            betting_window_secs: 0,
        }
        .data(),
        dead_heat::accounts::InitializeRace {
            race,
            authority: payer.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    send_tx(&mut svm, &payer, init_ix, &[&payer]).expect("initialize_race failed");

    let race_state = load_race(&svm, &race);
    assert_eq!(race_state.race_id, 1);
    assert_eq!(race_state.state, RaceState::Betting);
    assert_eq!(race_state.total_pot, 0);
    assert_eq!(
        race_state.betting_closes_at, 0,
        "a race without a betting window must record no scheduled close"
    );
    let race_lamports_after_init = svm.get_account(&race).unwrap().lamports;

    // --- initialize_race(2, 3600s window) records a close time -----------
    let race2 = race_pda(&program_id, 2);
    let init2_ix = Instruction::new_with_bytes(
        program_id,
        &dead_heat::instruction::InitializeRace {
            race_id: 2,
            betting_window_secs: 3600,
        }
        .data(),
        dead_heat::accounts::InitializeRace {
            race: race2,
            authority: payer.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    send_tx(&mut svm, &payer, init2_ix, &[&payer]).expect("initialize_race (windowed) failed");
    let race2_state = load_race(&svm, &race2);
    assert!(
        race2_state.betting_closes_at >= 3600,
        "windowed race must close at now + window (got {})",
        race2_state.betting_closes_at
    );

    // --- place_bet(race 1, horse 3, 500_000 lamports) ---
    let bettor = Keypair::new();
    svm.airdrop(&bettor.pubkey(), LAMPORTS_PER_SOL).unwrap();
    let bet_amount: u64 = 500_000;
    let bet = bet_pda(&program_id, &race, &bettor.pubkey());
    let bet_ix = Instruction::new_with_bytes(
        program_id,
        &dead_heat::instruction::PlaceBet {
            race_id,
            horse: 3,
            amount: bet_amount,
        }
        .data(),
        dead_heat::accounts::PlaceBet {
            race,
            bet,
            bettor: bettor.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    send_tx(&mut svm, &bettor, bet_ix, &[&bettor]).expect("place_bet failed");

    let race_state = load_race(&svm, &race);
    assert_eq!(race_state.total_pot, bet_amount);
    // The pot lamports actually moved into the race account.
    assert_eq!(
        svm.get_account(&race).unwrap().lamports,
        race_lamports_after_init + bet_amount
    );

    let bet_account = svm.get_account(&bet).expect("bet account missing");
    let bet_state =
        Bet::try_deserialize(&mut &bet_account.data[..]).expect("bet deserialize failed");
    assert_eq!(bet_state.race, race);
    assert_eq!(bet_state.bettor, bettor.pubkey());
    assert_eq!(bet_state.horse, 3);
    assert_eq!(bet_state.amount, bet_amount);

    // --- an out-of-range horse must be rejected ---
    let bettor2 = Keypair::new();
    svm.airdrop(&bettor2.pubkey(), LAMPORTS_PER_SOL).unwrap();
    let bad_bet = bet_pda(&program_id, &race, &bettor2.pubkey());
    let bad_ix = Instruction::new_with_bytes(
        program_id,
        &dead_heat::instruction::PlaceBet {
            race_id,
            horse: 8, // NUM_HORSES is 8, valid indices are 0..8
            amount: 1_000,
        }
        .data(),
        dead_heat::accounts::PlaceBet {
            race,
            bet: bad_bet,
            bettor: bettor2.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    let res = send_tx(&mut svm, &bettor2, bad_ix, &[&bettor2]);
    assert!(res.is_err(), "bet on horse 8 should have been rejected");

    // Pot is unchanged after the rejected bet.
    let race_state = load_race(&svm, &race);
    assert_eq!(race_state.total_pot, bet_amount);
}
