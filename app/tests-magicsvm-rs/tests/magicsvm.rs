// Step 3 — Ephemeral Rollup delegation round-trip for DEAD HEAT.
//
// Mirrors the official counter example's MagicSVM test and the official
// binary-prediction example's bet flow (create + fund the Bet account on the
// base layer, delegate it, then act on it inside the ER):
//
//   base:  initialize_race
//   base:  open_bet x2        -> Bet PDAs created, stakes custodied by them,
//                                race pot still 0
//   base:  delegate_race, delegate_bet x2
//   ER:    apply_bet (bettor1) -> pot grows in the ER, stake moves bet -> race
//   ER:    commit_race (+bets as remaining accounts)
//                             -> pot visible on base, still delegated
//   ER:    apply_bet (bettor2) -> ER still live after a commit
//   ER:    undelegate_race (+bets)
//   base:  verify pot / lamports / bet records survived the round-trip
//
// Race layout (Anchor/borsh): disc(8) race_id(8) state(1) total_pot(8)
// winning_horse(1) seed_commit(32) seed(32) seed_revealed(1)
// betting_closes_at(8) bump(1).
// Bet layout: disc(8) race(32) bettor(32) horse(1) amount(8) applied(1) bump(1).

use {
    anchor_lang::{prelude::Pubkey, system_program, Id, InstructionData},
    dead_heat::{self, accounts, instruction, ScheduleLockArgs, BET_SEED, RACE_SEED},
    magicsvm::{MagicSVM, TransactionTarget},
    session_keys::{self, SessionTokenV2},
    solana_address::Address,
    solana_clock::Clock,
    solana_hash::Hash,
    solana_instruction::{AccountMeta, Instruction},
    solana_keypair::Keypair,
    solana_native_token::LAMPORTS_PER_SOL,
    solana_signer::Signer,
    solana_transaction::Transaction,
    std::{
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    },
    test_utils::{
        account_owner, account_u64, airdrop, as_address, as_pubkey, boot, client_ix,
        delegate_buffer_pda_from_delegated_account_and_owner_program,
        delegation_metadata_pda_from_delegated_account,
        delegation_record_pda_from_delegated_account, is_delegated, program_id_from_idl, send_tx,
        sign_tx, DelegationProgram, MagicProgram, MAGIC_CONTEXT_ID,
    },
};

const RACE_ID: u64 = 1;
const STATE_OFFSET: usize = 8 + 8; // disc + race_id
const POT_OFFSET: usize = STATE_OFFSET + 1;
const WINNING_HORSE_OFFSET: usize = POT_OFFSET + 8;
const SEED_COMMIT_OFFSET: usize = WINNING_HORSE_OFFSET + 1;
const SEED_OFFSET: usize = SEED_COMMIT_OFFSET + 32;
const SEED_REVEALED_OFFSET: usize = SEED_OFFSET + 32;
const CLOSES_AT_OFFSET: usize = SEED_REVEALED_OFFSET + 1;
const BET_HORSE_OFFSET: usize = 8 + 32 + 32;
const BET_AMOUNT_OFFSET: usize = BET_HORSE_OFFSET + 1;
const BET_APPLIED_OFFSET: usize = BET_AMOUNT_OFFSET + 8;

// VRF constants, from the official roll-dice example's MagicSVM test.
const VRF_PROGRAM_ID: Pubkey =
    Pubkey::from_str_const("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
const DEFAULT_EPHEMERAL_QUEUE: Pubkey =
    Pubkey::from_str_const("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
const SLOT_HASHES: Pubkey = Pubkey::from_str_const("SysvarS1otHashes111111111111111111111111111");

/// Advances one slot, which fulfills pending randomness requests, and
/// asserts exactly `expected` callbacks ran and succeeded. (Mirrors the
/// roll-dice example's helper.)
fn fulfill(svm: &mut MagicSVM, expected: usize) {
    let slot = svm.get_sysvar::<Clock>().slot;
    let results = svm.warp_to_slot(slot + 1);
    assert_eq!(results.len(), expected, "expected {expected} VRF callback(s)");
    for result in results {
        if let Err(failed) = result {
            panic!(
                "callback failed: {:?}\nlogs: {:#?}",
                failed.err, failed.meta.logs
            );
        }
    }
}

fn race_data(svm: &MagicSVM, target: TransactionTarget, race: &Address) -> Vec<u8> {
    svm.get_account_for(target, race)
        .expect("race account")
        .data
        .to_vec()
}

fn program_id() -> Pubkey {
    as_pubkey(&program_id_from_idl(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat.json",
    ))
}

fn program_address() -> Address {
    as_address(program_id())
}

fn signed(signers: &[&Keypair], instruction: Instruction, blockhash: Hash) -> Transaction {
    sign_tx(signers, &[instruction], blockhash)
}

fn ix(data: impl InstructionData, accounts: impl anchor_lang::ToAccountMetas) -> Instruction {
    client_ix(program_address(), data, accounts)
}

fn race_pda() -> Pubkey {
    Pubkey::find_program_address(&[RACE_SEED, &RACE_ID.to_le_bytes()], &program_id()).0
}

fn bet_pda(race: Pubkey, bettor: Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[BET_SEED, race.as_ref(), bettor.as_ref()], &program_id()).0
}

fn initialize_tx(
    race: Pubkey,
    payer: &Keypair,
    betting_window_secs: i64,
    blockhash: Hash,
) -> Transaction {
    signed(
        &[payer],
        ix(
            instruction::InitializeRace {
                race_id: RACE_ID,
                betting_window_secs,
            },
            accounts::InitializeRace {
                race,
                authority: as_pubkey(&payer.pubkey()),
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn open_bet_tx(
    race: Pubkey,
    bettor: &Keypair,
    horse: u8,
    amount: u64,
    blockhash: Hash,
) -> Transaction {
    let bettor_pubkey = as_pubkey(&bettor.pubkey());
    signed(
        &[bettor],
        ix(
            instruction::OpenBet {
                race_id: RACE_ID,
                horse,
                amount,
            },
            accounts::OpenBet {
                race,
                bet: bet_pda(race, bettor_pubkey),
                bettor: bettor_pubkey,
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn delegate_race_tx(
    race: Pubkey,
    payer: &Keypair,
    validator: Address,
    blockhash: Hash,
) -> Transaction {
    let mut instruction = ix(
        instruction::DelegateRace { race_id: RACE_ID },
        accounts::DelegateRace {
            payer: as_pubkey(&payer.pubkey()),
            buffer_pda: delegate_buffer_pda_from_delegated_account_and_owner_program(
                &race,
                &program_id(),
            ),
            delegation_record_pda: delegation_record_pda_from_delegated_account(&race),
            delegation_metadata_pda: delegation_metadata_pda_from_delegated_account(&race),
            pda: race,
            owner_program: program_id(),
            delegation_program: DelegationProgram::id(),
            system_program: system_program::ID,
        },
    );
    instruction
        .accounts
        .push(AccountMeta::new_readonly(validator, false));
    signed(&[payer], instruction, blockhash)
}

fn delegate_bet_tx(
    race: Pubkey,
    bettor: Pubkey,
    payer: &Keypair,
    validator: Address,
    blockhash: Hash,
) -> Transaction {
    let bet = bet_pda(race, bettor);
    let mut instruction = ix(
        instruction::DelegateBet {},
        accounts::DelegateBet {
            payer: as_pubkey(&payer.pubkey()),
            race,
            bettor,
            buffer_bet: delegate_buffer_pda_from_delegated_account_and_owner_program(
                &bet,
                &program_id(),
            ),
            delegation_record_bet: delegation_record_pda_from_delegated_account(&bet),
            delegation_metadata_bet: delegation_metadata_pda_from_delegated_account(&bet),
            bet,
            owner_program: program_id(),
            delegation_program: DelegationProgram::id(),
            system_program: system_program::ID,
        },
    );
    instruction
        .accounts
        .push(AccountMeta::new_readonly(validator, false));
    signed(&[payer], instruction, blockhash)
}

fn apply_bet_tx(race: Pubkey, bettor: &Keypair, blockhash: Hash) -> Transaction {
    let bettor_pubkey = as_pubkey(&bettor.pubkey());
    signed(
        &[bettor],
        ix(
            instruction::ApplyBet { race_id: RACE_ID },
            accounts::ApplyBet {
                payer: bettor_pubkey,
                bettor: bettor_pubkey,
                race,
                bet: bet_pda(race, bettor_pubkey),
                session_token: None,
            },
        ),
        blockhash,
    )
}

/// commit_race / undelegate_race, with the race's Bet PDAs appended as
/// remaining accounts so their ER state is committed / undelegated too.
fn commit_style_tx(
    race: Pubkey,
    bets: &[Pubkey],
    payer: &Keypair,
    data: impl InstructionData,
    blockhash: Hash,
) -> Transaction {
    let mut instruction = ix(
        data,
        accounts::CommitRace {
            payer: as_pubkey(&payer.pubkey()),
            race,
            magic_program: MagicProgram::id(),
            magic_context: MAGIC_CONTEXT_ID,
        },
    );
    for bet in bets {
        instruction
            .accounts
            .push(AccountMeta::new(as_address(*bet), false));
    }
    signed(&[payer], instruction, blockhash)
}

#[test]
fn dead_heat_local_er_round_trip() {
    let payer = Keypair::new();
    let bettor1 = Keypair::new();
    let bettor2 = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        5 * LAMPORTS_PER_SOL,
    );
    airdrop(&mut svm, &bettor1.pubkey(), 5 * LAMPORTS_PER_SOL);
    airdrop(&mut svm, &bettor2.pubkey(), 5 * LAMPORTS_PER_SOL);

    let race = race_pda();
    let race_address = as_address(race);
    let bet1 = bet_pda(race, as_pubkey(&bettor1.pubkey()));
    let bet2 = bet_pda(race, as_pubkey(&bettor2.pubkey()));
    let bet1_address = as_address(bet1);
    let bet2_address = as_address(bet2);
    let program_id = program_address();
    let bet1_amount = 500_000u64;
    let bet2_amount = 250_000u64;

    // --- base: initialize the race --------------------------------------
    let initialize = initialize_tx(
        race,
        &payer,
        0,
        svm.latest_blockhash_for(TransactionTarget::Base),
        );
    send_tx(&mut svm, TransactionTarget::Base, initialize, "initialize_race");
    assert_eq!(
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        0
    );

    // --- base: open both bets (Bet PDAs created + funded, pot untouched) -
    let open1 = open_bet_tx(
        race,
        &bettor1,
        3,
        bet1_amount,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, open1, "open_bet (bettor1)");
    let open2 = open_bet_tx(
        race,
        &bettor2,
        5,
        bet2_amount,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, open2, "open_bet (bettor2)");

    assert_eq!(
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        0,
        "opening a bet must not touch the pot before it is applied in the ER"
    );
    let bet1_base = svm
        .get_account_for(TransactionTarget::Base, &bet1_address)
        .expect("bet1 must exist on base after open_bet");
    assert_eq!(bet1_base.data[BET_HORSE_OFFSET], 3);
    assert_eq!(bet1_base.data[BET_APPLIED_OFFSET], 0);
    assert_eq!(
        account_u64(
            &svm,
            TransactionTarget::Base,
            &bet1_address,
            BET_AMOUNT_OFFSET
        ),
        bet1_amount
    );
    let bet1_lamports_before = bet1_base.lamports;
    assert!(
        bet1_lamports_before >= bet1_amount,
        "bet1 must custody its stake"
    );

    // --- base: delegate race + both bets ---------------------------------
    let validator = svm.validator_identity();
    let delegate_race = delegate_race_tx(
        race,
        &payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(
        &mut svm,
        TransactionTarget::Base,
        delegate_race,
        "delegate_race",
    );
    assert!(is_delegated(&svm, &race_address));

    for (bettor, label) in [(&bettor1, "delegate_bet (bettor1)"), (&bettor2, "delegate_bet (bettor2)")] {
        let tx = delegate_bet_tx(
            race,
            as_pubkey(&bettor.pubkey()),
            &payer,
            validator,
            svm.latest_blockhash_for(TransactionTarget::Base),
        );
        send_tx(&mut svm, TransactionTarget::Base, tx, label);
    }
    assert!(is_delegated(&svm, &bet1_address));
    assert!(is_delegated(&svm, &bet2_address));

    // --- ER: apply bettor1's bet while the race lives in the ER ----------
    let apply1 = apply_bet_tx(
        race,
        &bettor1,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, apply1, "apply_bet (ER, bettor1)");
    assert_eq!(
        account_u64(
            &svm,
            TransactionTarget::Ephemeral,
            &race_address,
            POT_OFFSET
        ),
        bet1_amount,
        "ER pot must reflect the applied bet"
    );
    let bet1_er = svm
        .get_account_for(TransactionTarget::Ephemeral, &bet1_address)
        .expect("bet1 must exist in the ER");
    assert_eq!(bet1_er.data[BET_APPLIED_OFFSET], 1, "bet1 must be marked applied in the ER");

    // --- ER: commit -> state lands on base, accounts stay delegated ------
    let commit = commit_style_tx(
        race,
        &[bet1, bet2],
        &payer,
        instruction::CommitRace { race_id: RACE_ID },
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, commit, "commit_race");
    assert_eq!(
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        bet1_amount,
        "base pot must reflect the committed ER bet"
    );
    assert!(is_delegated(&svm, &race_address));
    assert!(is_delegated(&svm, &bet1_address));

    // --- ER: apply bettor2's bet after the commit (ER still live) --------
    let apply2 = apply_bet_tx(
        race,
        &bettor2,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, apply2, "apply_bet (ER, bettor2)");
    assert_eq!(
        account_u64(
            &svm,
            TransactionTarget::Ephemeral,
            &race_address,
            POT_OFFSET
        ),
        bet1_amount + bet2_amount,
        "ER pot must accumulate both bets"
    );

    // --- ER: commit + undelegate everything -------------------------------
    let undelegate = commit_style_tx(
        race,
        &[bet1, bet2],
        &payer,
        instruction::UndelegateRace { race_id: RACE_ID },
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(
        &mut svm,
        TransactionTarget::Ephemeral,
        undelegate,
        "undelegate_race",
    );

    // --- base: verify the round-trip --------------------------------------
    assert_eq!(
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        bet1_amount + bet2_amount,
        "base pot must equal both ER-applied bets after undelegation"
    );
    assert_eq!(
        account_owner(&svm, TransactionTarget::Base, &race_address),
        program_id,
        "race ownership must return to dead_heat after undelegation"
    );
    assert!(!is_delegated(&svm, &race_address));
    assert!(!is_delegated(&svm, &bet1_address));
    assert!(!is_delegated(&svm, &bet2_address));

    let race_account = svm
        .get_account_for(TransactionTarget::Base, &race_address)
        .expect("race must exist on base after undelegation");
    assert!(
        race_account.lamports >= bet1_amount + bet2_amount,
        "race must custody the pot lamports after undelegation (has {})",
        race_account.lamports
    );

    let bet1_after = svm
        .get_account_for(TransactionTarget::Base, &bet1_address)
        .expect("bet1 must exist on base after undelegation");
    assert_eq!(bet1_after.data[BET_HORSE_OFFSET], 3, "bet1 horse must survive");
    assert_eq!(
        bet1_after.data[BET_APPLIED_OFFSET], 1,
        "bet1 applied flag must survive the round-trip"
    );
    assert_eq!(
        account_u64(
            &svm,
            TransactionTarget::Base,
            &bet1_address,
            BET_AMOUNT_OFFSET
        ),
        bet1_amount,
        "bet1 amount must survive the round-trip"
    );
    assert_eq!(
        bet1_after.lamports,
        bet1_lamports_before - bet1_amount,
        "bet1's stake lamports must have moved into the race account"
    );
    let bet2_after = svm
        .get_account_for(TransactionTarget::Base, &bet2_address)
        .expect("bet2 must exist on base after undelegation");
    assert_eq!(bet2_after.data[BET_APPLIED_OFFSET], 1);
    assert_eq!(bet2_after.data[BET_HORSE_OFFSET], 5);

    println!(
        "round-trip OK: base pot = {} lamports, race lamports = {}, owner = {}",
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        race_account.lamports,
        race_account.owner
    );
}

fn lock_race_tx(race: Pubkey, payer: &Keypair, blockhash: Hash) -> Transaction {
    let (program_identity, _) =
        Pubkey::find_program_address(&[b"identity"], &program_id());
    signed(
        &[payer],
        ix(
            instruction::LockRace { race_id: RACE_ID },
            accounts::LockRace {
                payer: as_pubkey(&payer.pubkey()),
                race,
                oracle_queue: DEFAULT_EPHEMERAL_QUEUE,
                program_identity,
                vrf_program: VRF_PROGRAM_ID,
                slot_hashes: SLOT_HASHES,
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

// Step 4 — VRF race seed inside the ER.
//
//   base:  initialize_race, open_bet (bettor1)
//   base:  delegate_race, delegate_bet
//   ER:    apply_bet            -> pot funded in the ER
//   ER:    lock_race            -> Betting -> Locked, seed_commit recorded,
//                                  VRF randomness requested
//   ER:    lock_race again      -> must FAIL (race no longer Betting)
//   warp:  next slot            -> the VRF oracle's callback runs on the ER
//   ER:    verify seed revealed, winning horse == derivation from the seed,
//          state still Locked
//   ER:    undelegate_race (+bet)
//   base:  verify seed / winner / state survived the trip home
#[test]
fn dead_heat_vrf_lock_and_callback_in_er() {
    let payer = Keypair::new();
    let bettor1 = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        5 * LAMPORTS_PER_SOL,
    );
    airdrop(&mut svm, &bettor1.pubkey(), 5 * LAMPORTS_PER_SOL);

    let race = race_pda();
    let race_address = as_address(race);
    let bet1 = bet_pda(race, as_pubkey(&bettor1.pubkey()));
    let bet_amount = 500_000u64;

    // --- base: initialize + open one bet ---------------------------------
    let initialize = initialize_tx(
        race,
        &payer,
        0,
        svm.latest_blockhash_for(TransactionTarget::Base),
        );
    send_tx(&mut svm, TransactionTarget::Base, initialize, "initialize_race");
    let open1 = open_bet_tx(
        race,
        &bettor1,
        3,
        bet_amount,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, open1, "open_bet (bettor1)");

    // --- base: delegate race + bet ----------------------------------------
    let validator = svm.validator_identity();
    let delegate_race = delegate_race_tx(
        race,
        &payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, delegate_race, "delegate_race");
    let delegate_bet = delegate_bet_tx(
        race,
        as_pubkey(&bettor1.pubkey()),
        &payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, delegate_bet, "delegate_bet");
    assert!(is_delegated(&svm, &race_address));

    // --- ER: apply the bet, then lock the race ----------------------------
    let apply1 = apply_bet_tx(
        race,
        &bettor1,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, apply1, "apply_bet (ER)");
    assert_eq!(
        account_u64(&svm, TransactionTarget::Ephemeral, &race_address, POT_OFFSET),
        bet_amount
    );
    assert_eq!(
        race_data(&svm, TransactionTarget::Ephemeral, &race_address)[STATE_OFFSET],
        0,
        "race must still be Betting before the lock"
    );

    let lock = lock_race_tx(
        race,
        &payer,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, lock, "lock_race (ER)");

    let locked = race_data(&svm, TransactionTarget::Ephemeral, &race_address);
    assert_eq!(locked[STATE_OFFSET], 1, "race must be Locked after lock_race");
    assert_ne!(
        &locked[SEED_COMMIT_OFFSET..SEED_COMMIT_OFFSET + 32],
        &[0u8; 32],
        "seed_commit must be recorded at lock time"
    );
    assert_eq!(
        &locked[SEED_OFFSET..SEED_OFFSET + 32],
        &[0u8; 32],
        "seed must NOT exist yet — it is only revealed by the callback"
    );
    assert_eq!(locked[SEED_REVEALED_OFFSET], 0);

    // --- ER: a second lock must fail ---------------------------------------
    let lock_again = lock_race_tx(
        race,
        &payer,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    let second = svm.send_transaction_to(TransactionTarget::Ephemeral, lock_again);
    assert!(second.is_err(), "locking an already-locked race must fail");
    svm.expire_blockhash_for(TransactionTarget::Ephemeral);

    // --- warp: the oracle fulfills the request in the next slot ------------
    fulfill(&mut svm, 1);

    let revealed = race_data(&svm, TransactionTarget::Ephemeral, &race_address);
    assert_eq!(revealed[STATE_OFFSET], 1, "race stays Locked after the callback");
    assert_eq!(revealed[SEED_REVEALED_OFFSET], 1, "seed must be marked revealed");
    let seed: [u8; 32] = revealed[SEED_OFFSET..SEED_OFFSET + 32]
        .try_into()
        .expect("seed slice");
    assert_ne!(seed, [0u8; 32], "revealed seed must be real randomness");
    let expected_winner = dead_heat::winning_horse_from_seed(&seed);
    assert_eq!(
        revealed[WINNING_HORSE_OFFSET], expected_winner,
        "stored winning horse must equal the pure derivation from the seed"
    );
    assert_eq!(
        &revealed[SEED_COMMIT_OFFSET..SEED_COMMIT_OFFSET + 32],
        &locked[SEED_COMMIT_OFFSET..SEED_COMMIT_OFFSET + 32],
        "seed_commit must not change at reveal time"
    );

    // --- ER: undelegate; base must show the revealed result -----------------
    let undelegate = commit_style_tx(
        race,
        &[bet1],
        &payer,
        instruction::UndelegateRace { race_id: RACE_ID },
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, undelegate, "undelegate_race");
    assert!(!is_delegated(&svm, &race_address));

    let base = race_data(&svm, TransactionTarget::Base, &race_address);
    assert_eq!(base[STATE_OFFSET], 1, "base race must be Locked");
    assert_eq!(base[SEED_REVEALED_OFFSET], 1);
    assert_eq!(&base[SEED_OFFSET..SEED_OFFSET + 32], &seed);
    assert_eq!(base[WINNING_HORSE_OFFSET], expected_winner);
    assert_eq!(
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        bet_amount,
        "pot must survive the VRF round-trip"
    );

    println!(
        "VRF OK: seed = {}, winning horse = {}",
        seed.iter().map(|b| format!("{b:02x}")).collect::<String>(),
        expected_winner
    );
}

// ===========================================================================
// Step 5a — session keys.
//
//   base:  bettor authorizes a session key once (create_session_v2)
//   base:  initialize_race, open_bet x2, delegate race + bets
//   ER:    bettor 1's bet applied signed ONLY by the session key + token
//   ER:    bettor 1's token used for bettor 2's bet      -> must FAIL
//   ER:    a stranger with no token for bettor 2's bet   -> must FAIL
//   ER:    bettor 2 applies their own bet with their wallet (still works)
//   base:  revoke the session; token account is gone
//   ER:    undelegate; base pot holds both bets
// ===========================================================================

fn session_program_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/session-keys.so")
}

fn session_token_pda(session_signer: &Keypair, authority: &Keypair) -> Pubkey {
    Pubkey::find_program_address(
        &[
            SessionTokenV2::SEED_PREFIX.as_bytes(),
            program_id().as_ref(),
            session_signer.pubkey().as_ref(),
            authority.pubkey().as_ref(),
        ],
        &session_keys::ID,
    )
    .0
}

/// Session tokens are validated against unix time, which the harness
/// otherwise leaves at its default; pin both chains to real "now".
fn set_clock_now(svm: &mut MagicSVM) -> i64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock")
        .as_secs() as i64;
    let mut clock: Clock = svm.get_sysvar();
    clock.unix_timestamp = now;
    svm.set_sysvar(&clock);
    svm.ephemeral_mut().set_sysvar(&clock);
    now
}

fn create_session_tx(
    session_token: Pubkey,
    session_signer: &Keypair,
    authority: &Keypair,
    valid_until: i64,
    blockhash: Hash,
) -> Transaction {
    let instruction = client_ix(
        as_address(session_keys::ID),
        session_keys::instruction::CreateSessionV2 {
            top_up: Some(true),
            valid_until: Some(valid_until),
            lamports: Some(5_000_000),
        },
        session_keys::accounts::CreateSessionTokenV2 {
            session_token: as_address(session_token),
            session_signer: session_signer.pubkey(),
            fee_payer: authority.pubkey(),
            authority: authority.pubkey(),
            target_program: program_address(),
            system_program: as_address(system_program::ID),
        },
    );
    sign_tx(&[authority, session_signer], &[instruction], blockhash)
}

fn revoke_session_tx(
    session_token: Pubkey,
    authority: &Keypair,
    blockhash: Hash,
) -> Transaction {
    let instruction = client_ix(
        as_address(session_keys::ID),
        session_keys::instruction::RevokeSessionV2 {},
        session_keys::accounts::RevokeSessionTokenV2 {
            session_token: as_address(session_token),
            fee_payer: authority.pubkey(),
            authority: authority.pubkey(),
            system_program: as_address(system_program::ID),
        },
    );
    sign_tx(&[authority], &[instruction], blockhash)
}

fn apply_bet_session_tx(
    race: Pubkey,
    bettor: Pubkey,
    signer: &Keypair,
    session_token: Option<Pubkey>,
    blockhash: Hash,
) -> Transaction {
    signed(
        &[signer],
        ix(
            instruction::ApplyBet { race_id: RACE_ID },
            accounts::ApplyBet {
                payer: as_pubkey(&signer.pubkey()),
                bettor,
                race,
                bet: bet_pda(race, bettor),
                session_token,
            },
        ),
        blockhash,
    )
}

#[test]
fn dead_heat_session_key_applies_bet_in_er() {
    let payer = Keypair::new();
    let bettor = Keypair::new();
    let bettor2 = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        5 * LAMPORTS_PER_SOL,
    );
    svm.add_program_from_file(as_address(session_keys::ID), session_program_path())
        .expect("session-keys program fixture");
    airdrop(&mut svm, &bettor.pubkey(), 5 * LAMPORTS_PER_SOL);
    airdrop(&mut svm, &bettor2.pubkey(), 5 * LAMPORTS_PER_SOL);
    let now = set_clock_now(&mut svm);

    let bettor_pubkey = as_pubkey(&bettor.pubkey());
    let bettor2_pubkey = as_pubkey(&bettor2.pubkey());
    let session_signer = Keypair::new();
    let race = race_pda();
    let race_address = as_address(race);
    let bet_amount = 500_000u64;

    // --- base: one wallet approval creates the session --------------------
    let session_token = session_token_pda(&session_signer, &bettor);
    let session_token_address = as_address(session_token);
    let create = create_session_tx(
        session_token,
        &session_signer,
        &bettor,
        now + 3600,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, create, "create_session_v2");
    assert_eq!(
        svm.get_account_for(TransactionTarget::Base, &session_token_address)
            .expect("session token account")
            .owner,
        as_address(session_keys::ID),
        "session token must belong to the session-keys program"
    );

    // --- base: race + both bettors' bets, all delegated --------------------
    let initialize = initialize_tx(
        race,
        &payer,
        0,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, initialize, "initialize_race");
    let open1 = open_bet_tx(
        race,
        &bettor,
        3,
        bet_amount,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, open1, "open_bet (bettor 1)");
    let open2 = open_bet_tx(
        race,
        &bettor2,
        5,
        bet_amount,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, open2, "open_bet (bettor 2)");

    let validator = svm.validator_identity();
    let delegate_race = delegate_race_tx(
        race,
        &payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, delegate_race, "delegate_race");
    for bettor_pk in [bettor_pubkey, bettor2_pubkey] {
        let delegate_bet = delegate_bet_tx(
            race,
            bettor_pk,
            &payer,
            validator,
            svm.latest_blockhash_for(TransactionTarget::Base),
        );
        send_tx(&mut svm, TransactionTarget::Base, delegate_bet, "delegate_bet");
    }

    // --- ER: the session key alone applies bettor 1's bet ------------------
    let apply_session = apply_bet_session_tx(
        race,
        bettor_pubkey,
        &session_signer,
        Some(session_token),
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(
        &mut svm,
        TransactionTarget::Ephemeral,
        apply_session,
        "apply_bet (session key)",
    );
    assert_eq!(
        account_u64(&svm, TransactionTarget::Ephemeral, &race_address, POT_OFFSET),
        bet_amount,
        "session-key apply must fund the pot"
    );

    // --- ER: bettor 1's token must NOT work for bettor 2's bet -------------
    let wrong_authority = apply_bet_session_tx(
        race,
        bettor2_pubkey,
        &session_signer,
        Some(session_token),
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    assert!(
        svm.send_transaction_to(TransactionTarget::Ephemeral, wrong_authority)
            .is_err(),
        "a session token must not authorize another bettor's bet"
    );
    svm.expire_blockhash_for(TransactionTarget::Ephemeral);

    // --- ER: no token + a stranger's signature must NOT work either --------
    let stranger = Keypair::new();
    let no_token = apply_bet_session_tx(
        race,
        bettor2_pubkey,
        &stranger,
        None,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    assert!(
        svm.send_transaction_to(TransactionTarget::Ephemeral, no_token)
            .is_err(),
        "without a session, only the bettor's own wallet may apply the bet"
    );
    svm.expire_blockhash_for(TransactionTarget::Ephemeral);

    // --- ER: bettor 2's own wallet still works ------------------------------
    let apply2 = apply_bet_tx(
        race,
        &bettor2,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, apply2, "apply_bet (bettor 2 wallet)");
    assert_eq!(
        account_u64(&svm, TransactionTarget::Ephemeral, &race_address, POT_OFFSET),
        2 * bet_amount
    );

    // --- base: revoke the session -------------------------------------------
    let revoke = revoke_session_tx(
        session_token,
        &bettor,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, revoke, "revoke_session_v2");
    assert!(
        svm.get_account_for(TransactionTarget::Base, &session_token_address)
            .is_none(),
        "revoked session token account must be closed"
    );

    // --- ER -> base: undelegate, pot intact ----------------------------------
    let bet1 = bet_pda(race, bettor_pubkey);
    let bet2 = bet_pda(race, bettor2_pubkey);
    let undelegate = commit_style_tx(
        race,
        &[bet1, bet2],
        &payer,
        instruction::UndelegateRace { race_id: RACE_ID },
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, undelegate, "undelegate_race");
    assert_eq!(
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        2 * bet_amount,
        "both bets (session + wallet) must survive the trip home"
    );

    println!("session-keys OK: 1-tap apply worked, cross-bettor and unsigned applies rejected");
}

// ===========================================================================
// Step 5b — crank: the ER task scheduler locks the race when the betting
// window ends, with no operator transaction.
//
//   base:  initialize_race(window = 120s) -> betting_closes_at = now + 120
//   base:  open_bet, delegate race + bet
//   ER:    apply_bet (pot funded)
//   ER:    crank_lock_race signed by a random keypair -> must FAIL
//          (only the crank-executor PDA may call it)
//   ER:    schedule_lock_race registers the repeating task
//   warp:  ticks fire while the window is open -> harmless no-ops
//   warp:  ER clock moved past the close -> a tick locks the race and the
//          VRF callback reveals the seed; later ticks stay no-ops
//   ER:    undelegate; base shows Locked + revealed seed + pot
// ===========================================================================

fn schedule_lock_tx(race: Pubkey, payer: &Keypair, blockhash: Hash) -> Transaction {
    let (program_identity, _) = Pubkey::find_program_address(&[b"identity"], &program_id());
    signed(
        &[payer],
        ix(
            instruction::ScheduleLockRace {
                race_id: RACE_ID,
                args: ScheduleLockArgs {
                    task_id: RACE_ID as i64,
                    execution_interval_millis: 100,
                    iterations: 200,
                },
            },
            accounts::ScheduleLockRace {
                magic_program: MagicProgram::id(),
                payer: as_pubkey(&payer.pubkey()),
                crank_signer: dead_heat::crank_signer_pda(&as_pubkey(&payer.pubkey())),
                race,
                oracle_queue: DEFAULT_EPHEMERAL_QUEUE,
                program_identity,
                vrf_program: VRF_PROGRAM_ID,
                slot_hashes: SLOT_HASHES,
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn crank_lock_tx(
    race: Pubkey,
    crank_signer: &Keypair,
    authority: Pubkey,
    blockhash: Hash,
) -> Transaction {
    let (program_identity, _) = Pubkey::find_program_address(&[b"identity"], &program_id());
    signed(
        &[crank_signer],
        ix(
            instruction::CrankLockRace { race_id: RACE_ID },
            accounts::CrankLockRace {
                crank_signer: as_pubkey(&crank_signer.pubkey()),
                authority,
                race,
                oracle_queue: DEFAULT_EPHEMERAL_QUEUE,
                program_identity,
                vrf_program: VRF_PROGRAM_ID,
                slot_hashes: SLOT_HASHES,
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn warp_expect_ok(svm: &mut MagicSVM, slot: u64) -> usize {
    let results = svm.warp_to_slot(slot);
    for r in &results {
        assert!(r.is_ok(), "crank execution failed: {:?}", r);
    }
    results.len()
}

#[test]
fn dead_heat_crank_locks_race_when_window_ends() {
    let payer = Keypair::new();
    let bettor1 = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        5 * LAMPORTS_PER_SOL,
    );
    airdrop(&mut svm, &bettor1.pubkey(), 5 * LAMPORTS_PER_SOL);
    let now = set_clock_now(&mut svm);

    let race = race_pda();
    let race_address = as_address(race);
    let bet1 = bet_pda(race, as_pubkey(&bettor1.pubkey()));
    let bet_amount = 500_000u64;
    let window = 120i64;

    // --- base: windowed race -------------------------------------------------
    let initialize = initialize_tx(
        race,
        &payer,
        window,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, initialize, "initialize_race (windowed)");
    let base = race_data(&svm, TransactionTarget::Base, &race_address);
    let closes_at = i64::from_le_bytes(
        base[CLOSES_AT_OFFSET..CLOSES_AT_OFFSET + 8]
            .try_into()
            .expect("closes_at slice"),
    );
    assert_eq!(closes_at, now + window, "betting_closes_at must be now + window");

    let open1 = open_bet_tx(
        race,
        &bettor1,
        3,
        bet_amount,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, open1, "open_bet");

    let validator = svm.validator_identity();
    let delegate_race = delegate_race_tx(
        race,
        &payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, delegate_race, "delegate_race");
    let delegate_bet = delegate_bet_tx(
        race,
        as_pubkey(&bettor1.pubkey()),
        &payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, delegate_bet, "delegate_bet");

    // --- ER: fund the pot ------------------------------------------------------
    let apply = apply_bet_tx(
        race,
        &bettor1,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, apply, "apply_bet");

    // --- ER: only the crank-executor PDA may call crank_lock_race --------------
    let impostor = Keypair::new();
    let bad_crank = crank_lock_tx(
        race,
        &impostor,
        as_pubkey(&payer.pubkey()),
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    assert!(
        svm.send_transaction_to(TransactionTarget::Ephemeral, bad_crank)
            .is_err(),
        "crank_lock_race must reject any signer but the crank-executor PDA"
    );
    svm.expire_blockhash_for(TransactionTarget::Ephemeral);

    // --- ER: register the repeating lock task -----------------------------------
    let schedule = schedule_lock_tx(
        race,
        &payer,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, schedule, "schedule_lock_race");

    // --- warp: the crank fires, but the window is still open -> no-ops -----------
    let slot0: u64 = svm.ephemeral().get_sysvar::<Clock>().slot;
    let fired = warp_expect_ok(&mut svm, slot0 + 6);
    assert!(fired >= 2, "crank must execute repeatedly (got {fired})");
    let still = race_data(&svm, TransactionTarget::Ephemeral, &race_address);
    assert_eq!(still[STATE_OFFSET], 0, "race must stay Betting before the window ends");
    assert_eq!(still[SEED_REVEALED_OFFSET], 0);

    // --- move ER time past the close; a tick must lock the race ------------------
    let mut eph_clock: Clock = svm.ephemeral().get_sysvar();
    eph_clock.unix_timestamp = closes_at + 1;
    svm.ephemeral_mut().set_sysvar(&eph_clock);

    let mut slot = slot0 + 14;
    warp_expect_ok(&mut svm, slot);
    for _ in 0..3 {
        let data = race_data(&svm, TransactionTarget::Ephemeral, &race_address);
        if data[SEED_REVEALED_OFFSET] == 1 {
            break;
        }
        slot += 4;
        warp_expect_ok(&mut svm, slot);
    }
    let locked = race_data(&svm, TransactionTarget::Ephemeral, &race_address);
    assert_eq!(locked[STATE_OFFSET], 1, "crank must lock the race after the window");
    assert_eq!(locked[SEED_REVEALED_OFFSET], 1, "VRF callback must reveal the seed");
    let seed: [u8; 32] = locked[SEED_OFFSET..SEED_OFFSET + 32]
        .try_into()
        .expect("seed slice");
    assert_ne!(seed, [0u8; 32], "crank-driven lock must produce real randomness");
    assert_eq!(
        locked[WINNING_HORSE_OFFSET],
        dead_heat::winning_horse_from_seed(&seed),
        "winning horse must equal the derivation from the revealed seed"
    );
    assert_eq!(
        account_u64(&svm, TransactionTarget::Ephemeral, &race_address, POT_OFFSET),
        bet_amount,
        "pot must be intact after the crank lock"
    );

    // --- later ticks are harmless no-ops ------------------------------------------
    let slot_now: u64 = svm.ephemeral().get_sysvar::<Clock>().slot;
    warp_expect_ok(&mut svm, slot_now + 6);
    let after = race_data(&svm, TransactionTarget::Ephemeral, &race_address);
    assert_eq!(after[STATE_OFFSET], 1);
    assert_eq!(&after[SEED_OFFSET..SEED_OFFSET + 32], &seed, "seed must not change");

    // --- undelegate; base shows the crank-produced result --------------------------
    let undelegate = commit_style_tx(
        race,
        &[bet1],
        &payer,
        instruction::UndelegateRace { race_id: RACE_ID },
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, undelegate, "undelegate_race");
    let base = race_data(&svm, TransactionTarget::Base, &race_address);
    assert_eq!(base[STATE_OFFSET], 1, "base race must be Locked");
    assert_eq!(base[SEED_REVEALED_OFFSET], 1);
    assert_eq!(&base[SEED_OFFSET..SEED_OFFSET + 32], &seed);
    assert_eq!(
        account_u64(&svm, TransactionTarget::Base, &race_address, POT_OFFSET),
        bet_amount
    );

    println!(
        "crank OK: race locked automatically at close; seed = {}",
        seed.iter().map(|b| format!("{b:02x}")).collect::<String>()
    );
}

// ===========================================================================
// Step 7 — settlement, refunds, trophy. Race-id-parameterized helpers (the
// Step 3–5 helpers above are bound to RACE_ID = 1).
// ===========================================================================

const BET_CLAIMED_OFFSET: usize = BET_APPLIED_OFFSET + 1;
const BET_TROPHY_OFFSET: usize = BET_CLAIMED_OFFSET + 1;
const BETS_APPLIED_OFFSET: usize = CLOSES_AT_OFFSET + 8;
const WINNING_STAKE_OFFSET: usize = BETS_APPLIED_OFFSET + 4;
// Step 12A additions to the Race layout (appended after
// total_winning_stake, before the bump).
const DEAD_HEAT_FLAG_OFFSET: usize = WINNING_STAKE_OFFSET + 8;
const TIED_RIVAL_OFFSET: usize = DEAD_HEAT_FLAG_OFFSET + 1;
const JACKPOT_ADDED_OFFSET: usize = TIED_RIVAL_OFFSET + 1;
// Jackpot account layout: disc(8) amount(8) bump(1).
const JACKPOT_AMOUNT_OFFSET: usize = 8;

fn race_pda_rid(race_id: u64) -> Pubkey {
    Pubkey::find_program_address(&[RACE_SEED, &race_id.to_le_bytes()], &program_id()).0
}

fn initialize_tx_rid(race_id: u64, race: Pubkey, payer: &Keypair, blockhash: Hash) -> Transaction {
    signed(
        &[payer],
        ix(
            instruction::InitializeRace {
                race_id,
                betting_window_secs: 0,
            },
            accounts::InitializeRace {
                race,
                authority: as_pubkey(&payer.pubkey()),
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn open_bet_tx_rid(
    race_id: u64,
    race: Pubkey,
    bettor: &Keypair,
    horse: u8,
    amount: u64,
    blockhash: Hash,
) -> Transaction {
    let bettor_pubkey = as_pubkey(&bettor.pubkey());
    signed(
        &[bettor],
        ix(
            instruction::OpenBet {
                race_id,
                horse,
                amount,
            },
            accounts::OpenBet {
                race,
                bet: bet_pda(race, bettor_pubkey),
                bettor: bettor_pubkey,
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn delegate_race_tx_rid(
    race_id: u64,
    race: Pubkey,
    payer: &Keypair,
    validator: Address,
    blockhash: Hash,
) -> Transaction {
    let mut instruction = ix(
        instruction::DelegateRace { race_id },
        accounts::DelegateRace {
            payer: as_pubkey(&payer.pubkey()),
            buffer_pda: delegate_buffer_pda_from_delegated_account_and_owner_program(
                &race,
                &program_id(),
            ),
            delegation_record_pda: delegation_record_pda_from_delegated_account(&race),
            delegation_metadata_pda: delegation_metadata_pda_from_delegated_account(&race),
            pda: race,
            owner_program: program_id(),
            delegation_program: DelegationProgram::id(),
            system_program: system_program::ID,
        },
    );
    instruction
        .accounts
        .push(AccountMeta::new_readonly(validator, false));
    signed(&[payer], instruction, blockhash)
}

fn apply_bet_tx_rid(race_id: u64, race: Pubkey, bettor: &Keypair, blockhash: Hash) -> Transaction {
    let bettor_pubkey = as_pubkey(&bettor.pubkey());
    signed(
        &[bettor],
        ix(
            instruction::ApplyBet { race_id },
            accounts::ApplyBet {
                payer: bettor_pubkey,
                bettor: bettor_pubkey,
                race,
                bet: bet_pda(race, bettor_pubkey),
                session_token: None,
            },
        ),
        blockhash,
    )
}

fn lock_race_tx_rid(race_id: u64, race: Pubkey, payer: &Keypair, blockhash: Hash) -> Transaction {
    let (program_identity, _) = Pubkey::find_program_address(&[b"identity"], &program_id());
    signed(
        &[payer],
        ix(
            instruction::LockRace { race_id },
            accounts::LockRace {
                payer: as_pubkey(&payer.pubkey()),
                race,
                oracle_queue: DEFAULT_EPHEMERAL_QUEUE,
                program_identity,
                vrf_program: VRF_PROGRAM_ID,
                slot_hashes: SLOT_HASHES,
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

/// Runs one race through the full ER flow (init -> open -> delegate ->
/// apply -> lock -> VRF fulfill) and returns (seed, winning horse).
/// Bets are (bettor index into `bettors`, horse, amount).
fn run_race_to_revealed(
    svm: &mut MagicSVM,
    payer: &Keypair,
    bettors: &[&Keypair],
    race_id: u64,
    bets: &[(usize, u8, u64)],
) -> ([u8; 32], u8) {
    let race = race_pda_rid(race_id);
    let race_address = as_address(race);
    let validator = svm.validator_identity();

    let init = initialize_tx_rid(
        race_id,
        race,
        payer,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(svm, TransactionTarget::Base, init, "initialize_race (rid)");
    for &(bi, horse, amount) in bets {
        let open = open_bet_tx_rid(
            race_id,
            race,
            bettors[bi],
            horse,
            amount,
            svm.latest_blockhash_for(TransactionTarget::Base),
        );
        send_tx(svm, TransactionTarget::Base, open, "open_bet (rid)");
    }
    let delegate_race = delegate_race_tx_rid(
        race_id,
        race,
        payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(svm, TransactionTarget::Base, delegate_race, "delegate_race (rid)");
    let mut seen_bettors: Vec<usize> = Vec::new();
    for &(bi, _, _) in bets {
        if seen_bettors.contains(&bi) {
            continue;
        }
        seen_bettors.push(bi);
        let bettor_pk = as_pubkey(&bettors[bi].pubkey());
        let delegate_bet = delegate_bet_tx(
            race,
            bettor_pk,
            payer,
            validator,
            svm.latest_blockhash_for(TransactionTarget::Base),
        );
        send_tx(svm, TransactionTarget::Base, delegate_bet, "delegate_bet (rid)");
    }
    for &(bi, _, _) in bets {
        let apply = apply_bet_tx_rid(
            race_id,
            race,
            bettors[bi],
            svm.latest_blockhash_for(TransactionTarget::Ephemeral),
        );
        send_tx(svm, TransactionTarget::Ephemeral, apply, "apply_bet (rid)");
    }
    let lock = lock_race_tx_rid(
        race_id,
        race,
        payer,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(svm, TransactionTarget::Ephemeral, lock, "lock_race (rid)");
    fulfill(svm, 1);
    let data = race_data(svm, TransactionTarget::Ephemeral, &race_address);
    assert_eq!(data[SEED_REVEALED_OFFSET], 1, "seed must be revealed");
    let seed: [u8; 32] = data[SEED_OFFSET..SEED_OFFSET + 32]
        .try_into()
        .expect("seed slice");
    (seed, data[WINNING_HORSE_OFFSET])
}

use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

// DeadHeatError codes (IDL-verified; 6000 + variant index).
const ERR_RACE_NOT_LOCKED: u32 = 6005;
const ERR_RACE_NOT_SETTLED: u32 = 6008;
const ERR_ALREADY_CLAIMED: u32 = 6011;
const ERR_NOT_WINNING_BET: u32 = 6012;
const ERR_BET_COUNT_MISMATCH: u32 = 6014;
const ERR_PAYOUT_NOT_CLAIMED: u32 = 6015;
const ERR_TROPHY_ALREADY_CLAIMED: u32 = 6016;
const ERR_ROLLED_OVER: u32 = 6017;

/// Base-layer transactions charge 5,000 lamports per signature in the
/// harness (ephemeral ones are fee-free); failed transactions still pay
/// the fee, exactly as on-chain. Every claim transaction below has
/// exactly one signer (the bettor), so a claimer's balance moves by
/// payout - FEE on success and by -FEE on a rejected claim.
const FEE: u64 = 5_000;

fn expect_custom_err(
    svm: &mut MagicSVM,
    target: TransactionTarget,
    tx: Transaction,
    code: u32,
    label: &str,
) {
    let failed = svm
        .send_transaction_to(target, tx)
        .expect_err(&format!("{label} must fail"));
    assert_eq!(
        failed.err,
        TransactionError::InstructionError(0, InstructionError::Custom(code)),
        "{label}: expected DeadHeatError {code}, got {:?}",
        failed.err
    );
    svm.expire_blockhash_for(target);
}

fn balance(svm: &MagicSVM, who: &Keypair) -> u64 {
    svm.get_balance(&who.pubkey()).unwrap_or(0)
}

/// Harness sync workaround (MagicSVM 0.3.0): after a SUCCESSFUL base
/// transaction writes an account that still has a delegation-metadata
/// PDA, the harness's post-transaction sync (`apply_base_account_state`)
/// re-marks the account delegated — its base owner flips back to the
/// delegation program — because the harness never closes the metadata
/// PDA when it processes undelegation. On the real chain no such
/// mechanism exists: undelegation returns the accounts to the owner
/// program for good, and settle/claim are ordinary sequential base
/// transactions. (No official example exercises sequential base writes
/// to a formerly-delegated PDA; they settle inside the ER or only read
/// on base.) The flip copies the post-transaction base state into the
/// harness's ephemeral ledger, so calling the harness's own
/// `undelegate_account` restores the base account — same data, owner
/// back with dead_heat — and the next base transaction can proceed.
/// Only the harness's bookkeeping is touched; every instruction under
/// test executes exactly as deployed, in its own transaction.
fn resync_undelegated(svm: &mut MagicSVM, accounts: &[Pubkey]) {
    for account in accounts {
        let address = as_address(*account);
        if is_delegated(svm, &address) {
            svm.undelegate_account(address);
        }
    }
}

fn jackpot_pda() -> Pubkey {
    Pubkey::find_program_address(&[dead_heat::JACKPOT_SEED], &program_id()).0
}

fn init_jackpot_tx(payer: &Keypair, blockhash: Hash) -> Transaction {
    signed(
        &[payer],
        ix(
            instruction::InitJackpot {},
            accounts::InitJackpot {
                jackpot: jackpot_pda(),
                authority: as_pubkey(&payer.pubkey()),
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn jackpot_amount(svm: &MagicSVM, target: TransactionTarget) -> u64 {
    account_u64(svm, target, &as_address(jackpot_pda()), JACKPOT_AMOUNT_OFFSET)
}

fn jackpot_lamports(svm: &MagicSVM, target: TransactionTarget) -> u64 {
    svm.get_account_for(target, &as_address(jackpot_pda()))
        .expect("jackpot account")
        .lamports
}

fn settle_race_tx(
    race_id: u64,
    race: Pubkey,
    bets: &[Pubkey],
    payer: &Keypair,
    blockhash: Hash,
) -> Transaction {
    let mut instruction = ix(
        instruction::SettleRace { race_id },
        accounts::SettleRace {
            race,
            jackpot: jackpot_pda(),
            payer: as_pubkey(&payer.pubkey()),
        },
    );
    for bet in bets {
        instruction
            .accounts
            .push(AccountMeta::new(as_address(*bet), false));
    }
    signed(&[payer], instruction, blockhash)
}

fn claim_payout_tx(race_id: u64, race: Pubkey, bettor: &Keypair, blockhash: Hash) -> Transaction {
    let bettor_pubkey = as_pubkey(&bettor.pubkey());
    signed(
        &[bettor],
        ix(
            instruction::ClaimPayout { race_id },
            accounts::ClaimPayout {
                race,
                bet: bet_pda(race, bettor_pubkey),
                bettor: bettor_pubkey,
            },
        ),
        blockhash,
    )
}

fn trophy_asset_pda(race: Pubkey, bettor: Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[
            dead_heat::TROPHY_SEED,
            race.as_ref(),
            bettor.as_ref(),
        ],
        &program_id(),
    )
    .0
}

fn trophy_authority_pda() -> Pubkey {
    Pubkey::find_program_address(&[dead_heat::TROPHY_AUTHORITY_SEED], &program_id()).0
}

fn claim_trophy_tx(race_id: u64, race: Pubkey, bettor: &Keypair, blockhash: Hash) -> Transaction {
    let bettor_pubkey = as_pubkey(&bettor.pubkey());
    signed(
        &[bettor],
        ix(
            instruction::ClaimTrophy { race_id },
            accounts::ClaimTrophy {
                race,
                bet: bet_pda(race, bettor_pubkey),
                bettor: bettor_pubkey,
                trophy_asset: trophy_asset_pda(race, bettor_pubkey),
                trophy_authority: trophy_authority_pda(),
                mpl_core_program: dead_heat::MPL_CORE_ID,
                system_program: system_program::ID,
            },
        ),
        blockhash,
    )
}

fn mpl_core_program_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mpl-core.so")
}

/// Shared setup for the settlement tests: a race with four applied bets
/// (A: horse 0 / 500_000, B: horse 5 / 333_333, C: horse 3 / 500_000,
/// D: horse 5 / 250_000; pot 1_583_333), locked in the ER, seed revealed,
/// everything undelegated back to base.
///
/// The harness oracle's seed is a deterministic function of the SVM's
/// exact transaction history from boot (the Step 4/5 flows reproduce
/// their seed byte-for-byte across runs; a Step 7 probe confirmed the
/// seed MOVES when the preceding history changes). For THIS exact flow
/// the winner is horse 5 — so B and D win, A and C lose. If this setup's
/// flow ever changes, re-pin the winner from a run before trusting the
/// payout constants below.
struct SettledRace {
    svm: MagicSVM,
    payer: Keypair,
    a: Keypair,
    b: Keypair,
    c: Keypair,
    d: Keypair,
    race: Pubkey,
    bets: [Pubkey; 4],
}

const SETTLE_AMOUNTS: [u64; 4] = [500_000, 333_333, 500_000, 250_000];
const SETTLE_POT: u64 = 1_583_333;
const SETTLE_WINNING_STAKE: u64 = 583_333; // B 333_333 + D 250_000 on horse 5

fn race_to_locked_revealed_undelegated() -> SettledRace {
    let payer = Keypair::new();
    let a = Keypair::new();
    let b = Keypair::new();
    let c = Keypair::new();
    let d = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        5 * LAMPORTS_PER_SOL,
    );
    for kp in [&a, &b, &c, &d] {
        airdrop(&mut svm, &kp.pubkey(), 5 * LAMPORTS_PER_SOL);
    }
    let race = race_pda();
    let race_address = as_address(race);
    let bettors: [&Keypair; 4] = [&a, &b, &c, &d];
    let horses = [0u8, 5, 3, 5];
    let bets: [Pubkey; 4] = std::array::from_fn(|i| {
        bet_pda(race, as_pubkey(&bettors[i].pubkey()))
    });

    let init = initialize_tx(
        race,
        &payer,
        0,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, init, "initialize_race");
    for i in 0..4 {
        let open = open_bet_tx(
            race,
            bettors[i],
            horses[i],
            SETTLE_AMOUNTS[i],
            svm.latest_blockhash_for(TransactionTarget::Base),
        );
        send_tx(&mut svm, TransactionTarget::Base, open, "open_bet");
    }
    let validator = svm.validator_identity();
    let delegate_race = delegate_race_tx(
        race,
        &payer,
        validator,
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    send_tx(&mut svm, TransactionTarget::Base, delegate_race, "delegate_race");
    for (i, bettor) in bettors.iter().enumerate() {
        let delegate_bet = delegate_bet_tx(
            race,
            as_pubkey(&bettor.pubkey()),
            &payer,
            validator,
            svm.latest_blockhash_for(TransactionTarget::Base),
        );
        send_tx(&mut svm, TransactionTarget::Base, delegate_bet, "delegate_bet");
        let _ = i;
    }
    for bettor in &bettors {
        let apply = apply_bet_tx(
            race,
            bettor,
            svm.latest_blockhash_for(TransactionTarget::Ephemeral),
        );
        send_tx(&mut svm, TransactionTarget::Ephemeral, apply, "apply_bet");
    }
    assert_eq!(
        account_u64(&svm, TransactionTarget::Ephemeral, &race_address, POT_OFFSET),
        SETTLE_POT,
        "ER pot must hold all four stakes"
    );
    assert_eq!(
        u32::from_le_bytes(
            race_data(&svm, TransactionTarget::Ephemeral, &race_address)
                [BETS_APPLIED_OFFSET..BETS_APPLIED_OFFSET + 4]
                .try_into()
                .unwrap()
        ),
        4,
        "bets_applied counter must count all four ER applies"
    );

    let lock = lock_race_tx(
        race,
        &payer,
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, lock, "lock_race");
    fulfill(&mut svm, 1);
    let revealed = race_data(&svm, TransactionTarget::Ephemeral, &race_address);
    assert_eq!(revealed[SEED_REVEALED_OFFSET], 1);
    assert_eq!(
        revealed[WINNING_HORSE_OFFSET], 5,
        "flow-pinned winner for this exact setup is horse 5 (see SettledRace doc)"
    );
    assert_eq!(
        revealed[WINNING_HORSE_OFFSET],
        dead_heat::winning_horse_from_seed(
            revealed[SEED_OFFSET..SEED_OFFSET + 32]
                .try_into()
                .expect("seed slice")
        ),
        "stored winner must equal the derivation from the revealed seed"
    );

    let undelegate = commit_style_tx(
        race,
        &bets,
        &payer,
        instruction::UndelegateRace { race_id: RACE_ID },
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(&mut svm, TransactionTarget::Ephemeral, undelegate, "undelegate_race");
    assert!(!is_delegated(&svm, &race_address));

    SettledRace {
        svm,
        payer,
        a,
        b,
        c,
        d,
        race,
        bets,
    }
}

// Step 7a — settlement: exact pari-mutuel payouts on the base layer.
//
//   (race arrives Locked + revealed + undelegated, winner = horse 5)
//   base: claim before settle            -> RaceNotSettled (6008)
//   base: settle with 3 of 4 bet accounts -> BetCountMismatch (6014)
//   base: settle with all 4              -> Settled, winning stake 583_333
//   base: settle again                   -> RaceNotLocked (6005)
//   base: loser A claims                 -> NotWinningBet (6012)
//   base: winner B claims                -> +904_761 lamports exactly
//   base: winner B claims again          -> AlreadyClaimed (6011)
//   base: winner D claims                -> +678_571 lamports exactly
//   base: race keeps exactly 1 lamport of dust over its rent reserve
#[test]
fn dead_heat_settlement_pays_winners_exactly() {
    let mut s = race_to_locked_revealed_undelegated();
    let race_address = as_address(s.race);
    let base = TransactionTarget::Base;

    // Settlement v2 requires the Golden Jackpot account; it is created
    // here (after the race flow, so the flow-pinned seed above is
    // untouched) and starts empty, so this race must settle exactly as
    // it did before the jackpot existed.
    let init_jackpot = init_jackpot_tx(&s.payer, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, init_jackpot, "init_jackpot");

    // --- claim before settle must fail ------------------------------------
    let early_claim = claim_payout_tx(
        RACE_ID,
        s.race,
        &s.b,
        s.svm.latest_blockhash_for(base),
    );
    expect_custom_err(&mut s.svm, base, early_claim, ERR_RACE_NOT_SETTLED, "claim before settle");

    // --- settle with an incomplete bet set must fail -----------------------
    let partial = settle_race_tx(
        RACE_ID,
        s.race,
        &s.bets[..3],
        &s.payer,
        s.svm.latest_blockhash_for(base),
    );
    expect_custom_err(&mut s.svm, base, partial, ERR_BET_COUNT_MISMATCH, "settle with 3 of 4 bets");

    // --- settle for real -----------------------------------------------------
    let settle = settle_race_tx(
        RACE_ID,
        s.race,
        &s.bets,
        &s.payer,
        s.svm.latest_blockhash_for(base),
    );
    send_tx(&mut s.svm, base, settle, "settle_race");
    resync_undelegated(&mut s.svm, &[s.race, s.bets[0], s.bets[1], s.bets[2], s.bets[3]]);
    let settled = race_data(&s.svm, base, &race_address);
    assert_eq!(settled[STATE_OFFSET], 2, "race must be Settled (state 2)");
    assert_eq!(
        account_u64(&s.svm, base, &race_address, WINNING_STAKE_OFFSET),
        SETTLE_WINNING_STAKE,
        "recorded winning stake must be B + D stakes on horse 5"
    );
    assert_eq!(
        account_u64(&s.svm, base, &race_address, JACKPOT_ADDED_OFFSET),
        0,
        "jackpot was empty at settle time, so nothing may be added to the pot"
    );
    assert_eq!(
        jackpot_amount(&s.svm, base),
        0,
        "a race with winning bettors and an empty jackpot leaves the jackpot at 0"
    );
    assert_eq!(
        account_u64(&s.svm, base, &race_address, POT_OFFSET),
        SETTLE_POT,
        "total_pot is the recorded payout basis and must not move at settle"
    );

    // --- settling twice must fail ---------------------------------------------
    let again = settle_race_tx(
        RACE_ID,
        s.race,
        &s.bets,
        &s.payer,
        s.svm.latest_blockhash_for(base),
    );
    expect_custom_err(&mut s.svm, base, again, ERR_RACE_NOT_LOCKED, "settle twice");

    // --- snapshots --------------------------------------------------------------
    let race_lamports_before = s
        .svm
        .get_account_for(base, &race_address)
        .expect("race account")
        .lamports;
    let reserve = race_lamports_before - SETTLE_POT;
    let bal_a0 = balance(&s.svm, &s.a);
    let bal_b0 = balance(&s.svm, &s.b);
    let bal_c0 = balance(&s.svm, &s.c);
    let bal_d0 = balance(&s.svm, &s.d);

    // Expected payouts via the program's own pure function, pinned to
    // hand-computed values (verified independently):
    // B floor(333_333 * 1_583_333 / 583_333) = 904_761,
    // D floor(250_000 * 1_583_333 / 583_333) = 678_571; dust = 1 lamport.
    let expect_b = dead_heat::pari_mutuel_payout(SETTLE_AMOUNTS[1], SETTLE_POT, SETTLE_WINNING_STAKE);
    let expect_d = dead_heat::pari_mutuel_payout(SETTLE_AMOUNTS[3], SETTLE_POT, SETTLE_WINNING_STAKE);
    assert_eq!(expect_b, 904_761);
    assert_eq!(expect_d, 678_571);
    assert_eq!(SETTLE_POT - expect_b - expect_d, 1, "expected dust is exactly 1 lamport");

    // --- loser A claims -> rejected, nothing moves ------------------------------
    let loser_claim = claim_payout_tx(RACE_ID, s.race, &s.a, s.svm.latest_blockhash_for(base));
    expect_custom_err(&mut s.svm, base, loser_claim, ERR_NOT_WINNING_BET, "loser claim");
    assert_eq!(
        balance(&s.svm, &s.a),
        bal_a0 - FEE,
        "loser gains nothing; a rejected claim still pays the fee"
    );

    // --- winner B claims ---------------------------------------------------------
    let claim_b = claim_payout_tx(RACE_ID, s.race, &s.b, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, claim_b, "claim_payout (B)");
    resync_undelegated(&mut s.svm, &[s.race, s.bets[1]]);
    assert_eq!(
        balance(&s.svm, &s.b),
        bal_b0 + expect_b - FEE,
        "B's balance must grow by exactly the pari-mutuel payout (net of the claim fee)"
    );
    let bet_b = s
        .svm
        .get_account_for(base, &as_address(s.bets[1]))
        .expect("bet B");
    assert_eq!(bet_b.data[BET_CLAIMED_OFFSET], 1, "B's bet must be marked claimed");

    // --- double claim -> rejected --------------------------------------------------
    let claim_b2 = claim_payout_tx(RACE_ID, s.race, &s.b, s.svm.latest_blockhash_for(base));
    expect_custom_err(&mut s.svm, base, claim_b2, ERR_ALREADY_CLAIMED, "double claim");
    assert_eq!(
        balance(&s.svm, &s.b),
        bal_b0 + expect_b - 2 * FEE,
        "double claim pays nothing twice; only its fee is charged"
    );

    // --- winner D claims --------------------------------------------------------------
    let claim_d = claim_payout_tx(RACE_ID, s.race, &s.d, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, claim_d, "claim_payout (D)");
    resync_undelegated(&mut s.svm, &[s.race, s.bets[3]]);
    assert_eq!(balance(&s.svm, &s.d), bal_d0 + expect_d - FEE);

    // --- loser C claims -> rejected -------------------------------------------------------
    let loser_c = claim_payout_tx(RACE_ID, s.race, &s.c, s.svm.latest_blockhash_for(base));
    expect_custom_err(&mut s.svm, base, loser_c, ERR_NOT_WINNING_BET, "loser C claim");
    assert_eq!(balance(&s.svm, &s.c), bal_c0 - FEE);

    // --- final accounting: the race keeps its reserve + exactly the dust -------------------
    let race_lamports_after = s
        .svm
        .get_account_for(base, &race_address)
        .expect("race account")
        .lamports;
    assert_eq!(
        race_lamports_after,
        reserve + 1,
        "after both payouts the race must hold rent reserve + 1 lamport of dust"
    );
    assert_eq!(
        race_lamports_before - race_lamports_after,
        expect_b + expect_d,
        "every lamport that left the race is accounted for by the two payouts"
    );

    println!(
        "settlement OK: pot {SETTLE_POT}, B +{expect_b}, D +{expect_d}, dust 1 lamport retained"
    );
}

// ============================================================================
// Step 12A — DEAD HEAT → sudden-death sprint (winner derivation v2) and
// the GOLDEN JACKPOT ROLLOVER (settlement v2).
//
// The Step 7b full-refund test that used to live here was REPLACED by
// the rollover tests below: since settlement v2, a race whose winner
// nobody backed no longer refunds — its whole pot rolls into the
// Golden Jackpot PDA, the race still settles, and claims against it
// reject with RolledOver (6017). The settlement test above (Step 7a)
// doubles as case (d): a normal race with an empty jackpot settles and
// pays exactly as before, with `jackpot_added` recorded as 0.
//
// Flow pins (deterministic harness oracle, probed for Step 12A):
// race 13 with bets only on horses 3 (500_000) and 5 (250_000) reveals
// winner 7 (not a dead heat); race 14 after race 13's rollover, with
// bets A:0/400_000 B:3/333_333 C:3/500_000 D:5/250_000, reveals winner
// 3; race 15 after race 13's rollover, with bets on 3 and 5, reveals
// winner 0. The dead-heat test (case e) instead searches full-field
// races adaptively — the flow sequence is fixed, so it finds the same
// races on every run.
// ============================================================================

/// Undelegate a race and its bets back to the base layer (settle and
/// claim run on base, so this must happen first).
fn undelegate_race_and_bets(
    svm: &mut MagicSVM,
    race_id: u64,
    race: Pubkey,
    bets: &[Pubkey],
    payer: &Keypair,
) {
    let undelegate = commit_style_tx(
        race,
        bets,
        payer,
        instruction::UndelegateRace { race_id },
        svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    send_tx(svm, TransactionTarget::Ephemeral, undelegate, "undelegate_race");
    assert!(!is_delegated(svm, &as_address(race)), "race back on base");
    for bet in bets {
        assert!(!is_delegated(svm, &as_address(*bet)), "bet back on base");
    }
}

/// Run a whole race (init → open bets → delegate → apply in the ER →
/// lock → VRF reveal) and bring it back to the base layer, ready to
/// settle. Returns (seed, stored winner, race PDA, bet PDAs in
/// first-seen bettor order).
fn run_race_to_base(
    svm: &mut MagicSVM,
    payer: &Keypair,
    bettors: &[&Keypair],
    race_id: u64,
    bets: &[(usize, u8, u64)],
) -> ([u8; 32], u8, Pubkey, Vec<Pubkey>) {
    let (seed, winner) = run_race_to_revealed(svm, payer, bettors, race_id, bets);
    let race = race_pda_rid(race_id);
    let mut bet_pdas: Vec<Pubkey> = Vec::new();
    for &(bi, _, _) in bets {
        let pda = bet_pda(race, as_pubkey(&bettors[bi].pubkey()));
        if !bet_pdas.contains(&pda) {
            bet_pdas.push(pda);
        }
    }
    undelegate_race_and_bets(svm, race_id, race, &bet_pdas, payer);
    (seed, winner, race, bet_pdas)
}

fn race_lamports(svm: &MagicSVM, race: Pubkey) -> u64 {
    svm.get_account_for(TransactionTarget::Base, &as_address(race))
        .expect("race account")
        .lamports
}

fn settle_and_resync(svm: &mut MagicSVM, race_id: u64, race: Pubkey, bets: &[Pubkey], payer: &Keypair) {
    let base = TransactionTarget::Base;
    let settle = settle_race_tx(race_id, race, bets, payer, svm.latest_blockhash_for(base));
    send_tx(svm, base, settle, "settle_race");
    let mut all = vec![race];
    all.extend_from_slice(bets);
    resync_undelegated(svm, &all);
}

// Step 12A, case (a): a race whose winner nobody backed rolls its
// whole pot into the Golden Jackpot — no refunds — and every claim
// against it rejects with RolledOver.
#[test]
fn dead_heat_rollover_moves_pot_to_jackpot_and_claims_reject() {
    let payer = Keypair::new();
    let a = Keypair::new();
    let c = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        20 * LAMPORTS_PER_SOL,
    );
    airdrop(&mut svm, &a.pubkey(), 5 * LAMPORTS_PER_SOL);
    airdrop(&mut svm, &c.pubkey(), 5 * LAMPORTS_PER_SOL);
    let base = TransactionTarget::Base;
    let bettors = [&a, &c];

    // Race 13: bets on horses 3 and 5; the flow-pinned winner is 7.
    let (seed, winner, race, bets) = run_race_to_base(
        &mut svm,
        &payer,
        &bettors,
        13,
        &[(0, 3, 500_000), (1, 5, 250_000)],
    );
    assert_eq!(winner, 7, "flow-pinned winner for race 13");
    assert!(
        !dead_heat::derive_race_outcome(&seed).dead_heat,
        "race 13 must not be a dead heat"
    );
    let race_address = as_address(race);
    assert_eq!(race_data(&svm, base, &race_address)[DEAD_HEAT_FLAG_OFFSET], 0);
    let race_lamports_pre = race_lamports(&svm, race); // rent reserve + 750_000 pot

    let init = init_jackpot_tx(&payer, svm.latest_blockhash_for(base));
    send_tx(&mut svm, base, init, "init_jackpot");
    let jackpot_reserve = jackpot_lamports(&svm, base);
    assert_eq!(jackpot_amount(&svm, base), 0, "jackpot starts empty");

    settle_and_resync(&mut svm, 13, race, &bets, &payer);
    let settled = race_data(&svm, base, &race_address);
    assert_eq!(settled[STATE_OFFSET], 2, "race must be Settled");
    assert_eq!(
        account_u64(&svm, base, &race_address, WINNING_STAKE_OFFSET),
        0,
        "nobody backed the winner"
    );
    assert_eq!(
        account_u64(&svm, base, &race_address, JACKPOT_ADDED_OFFSET),
        0,
        "a rolled-over race receives nothing from the jackpot"
    );
    assert_eq!(
        jackpot_amount(&svm, base),
        750_000,
        "the race's whole pot must roll into the jackpot"
    );
    assert_eq!(
        jackpot_lamports(&svm, base),
        jackpot_reserve + 750_000,
        "jackpot lamports must grow by exactly the pot"
    );
    assert_eq!(
        race_lamports(&svm, race),
        race_lamports_pre - 750_000,
        "the pot must leave the race account (reserve only remains)"
    );

    // Every claim rejects with RolledOver; no bet is marked claimed
    // and no lamport is paid out.
    for bettor in [&a, &c] {
        let before = balance(&svm, bettor);
        let claim = claim_payout_tx(13, race, bettor, svm.latest_blockhash_for(base));
        expect_custom_err(&mut svm, base, claim, ERR_ROLLED_OVER, "claim on rolled-over race");
        assert_eq!(
            balance(&svm, bettor),
            before - FEE,
            "a rejected claim may only cost the fee — no refund, no payout"
        );
    }
    for bet in &bets {
        let data = svm
            .get_account_for(base, &as_address(*bet))
            .expect("bet account")
            .data;
        assert_eq!(
            data[BET_CLAIMED_OFFSET], 0,
            "rejected claims must not mark the bet claimed"
        );
    }

    println!("rollover OK: pot 750000 moved to the Golden Jackpot; claims reject with RolledOver");
}

// Step 12A, case (b): the next race WITH winning bettors drains the
// jackpot into its pot at settle time and pays out of pot + jackpot,
// lamport-exact.
#[test]
fn dead_heat_jackpot_pays_into_next_won_race() {
    let payer = Keypair::new();
    let a = Keypair::new();
    let b = Keypair::new();
    let c = Keypair::new();
    let d = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        20 * LAMPORTS_PER_SOL,
    );
    for kp in [&a, &b, &c, &d] {
        airdrop(&mut svm, &kp.pubkey(), 5 * LAMPORTS_PER_SOL);
    }
    let base = TransactionTarget::Base;
    let bettors = [&a, &b, &c, &d];

    // Race 13 rolls over (winner 7, bets on 3 and 5): jackpot := 750_000.
    let (_seed, winner13, race13, bets13) = run_race_to_base(
        &mut svm,
        &payer,
        &bettors,
        13,
        &[(0, 3, 500_000), (2, 5, 250_000)],
    );
    assert_eq!(winner13, 7, "flow-pinned winner for race 13");
    let init = init_jackpot_tx(&payer, svm.latest_blockhash_for(base));
    send_tx(&mut svm, base, init, "init_jackpot");
    let jackpot_reserve = jackpot_lamports(&svm, base);
    settle_and_resync(&mut svm, 13, race13, &bets13, &payer);
    assert_eq!(jackpot_amount(&svm, base), 750_000, "jackpot funded by race 13");

    // Race 14: flow-pinned winner 3, backed by B (333_333) and C
    // (500_000); A (horse 0, 400_000) and D (horse 5, 250_000) lose.
    // Pot 1_483_333; distributable = pot + jackpot = 2_233_333;
    // W = 833_333.
    let (_seed, winner14, race14, bets14) = run_race_to_base(
        &mut svm,
        &payer,
        &bettors,
        14,
        &[(0, 0, 400_000), (1, 3, 333_333), (2, 3, 500_000), (3, 5, 250_000)],
    );
    assert_eq!(winner14, 3, "flow-pinned winner for race 14");
    let race14_address = as_address(race14);
    let race14_lamports_pre = race_lamports(&svm, race14); // reserve + pot

    settle_and_resync(&mut svm, 14, race14, &bets14, &payer);
    let settled = race_data(&svm, base, &race14_address);
    assert_eq!(settled[STATE_OFFSET], 2, "race must be Settled");
    assert_eq!(
        account_u64(&svm, base, &race14_address, WINNING_STAKE_OFFSET),
        833_333,
        "winning stake must be B + C on horse 3"
    );
    assert_eq!(
        account_u64(&svm, base, &race14_address, JACKPOT_ADDED_OFFSET),
        750_000,
        "the whole jackpot must be recorded as added to this race"
    );
    assert_eq!(jackpot_amount(&svm, base), 0, "jackpot drains to zero");
    assert_eq!(
        jackpot_lamports(&svm, base),
        jackpot_reserve,
        "jackpot lamports return to the bare reserve"
    );
    assert_eq!(
        race_lamports(&svm, race14),
        race14_lamports_pre + 750_000,
        "the jackpot lamports must land in the race account"
    );

    // Exact payouts from pot + jackpot (pari_mutuel_payout over the
    // distributable 2_233_333): B = floor(333_333 * 2_233_333 /
    // 833_333) = 893_332; C = floor(500_000 * 2_233_333 / 833_333) =
    // 1_340_000; together 2_233_332, leaving exactly 1 lamport of dust.
    assert_eq!(dead_heat::pari_mutuel_payout(333_333, 2_233_333, 833_333), 893_332);
    assert_eq!(dead_heat::pari_mutuel_payout(500_000, 2_233_333, 833_333), 1_340_000);
    // bets14 is in first-seen bettor order: [A, B, C, D].
    for (bettor, bet, expect) in [(&b, bets14[1], 893_332u64), (&c, bets14[2], 1_340_000u64)] {
        let before = balance(&svm, bettor);
        let claim = claim_payout_tx(14, race14, bettor, svm.latest_blockhash_for(base));
        send_tx(&mut svm, base, claim, "claim_payout (jackpot race winner)");
        assert_eq!(
            balance(&svm, bettor),
            before + expect - FEE,
            "winner must be paid exactly out of pot + jackpot"
        );
        // A successful claim writes the race and the bet on base; the
        // harness re-marks written formerly-delegated accounts, so
        // re-sync before the next base transaction (see
        // resync_undelegated).
        resync_undelegated(&mut svm, &[race14, bet]);
    }
    for bettor in [&a, &d] {
        let before = balance(&svm, bettor);
        let claim = claim_payout_tx(14, race14, bettor, svm.latest_blockhash_for(base));
        expect_custom_err(&mut svm, base, claim, ERR_NOT_WINNING_BET, "loser claim (jackpot race)");
        assert_eq!(balance(&svm, bettor), before - FEE, "losers are only charged the fee");
    }
    assert_eq!(
        race_lamports(&svm, race14),
        race14_lamports_pre - 1_483_333 + 1,
        "race account ends at reserve + exactly 1 lamport of dust"
    );

    println!("jackpot payout OK: B +893332, C +1340000 from pot 1483333 + jackpot 750000, dust 1");
}

// Step 12A, case (c): two consecutive no-winner races accumulate in
// the jackpot.
#[test]
fn dead_heat_jackpot_accumulates_across_rollovers() {
    let payer = Keypair::new();
    let a = Keypair::new();
    let c = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        20 * LAMPORTS_PER_SOL,
    );
    airdrop(&mut svm, &a.pubkey(), 5 * LAMPORTS_PER_SOL);
    airdrop(&mut svm, &c.pubkey(), 5 * LAMPORTS_PER_SOL);
    let base = TransactionTarget::Base;
    let bettors = [&a, &c];
    let two_bets = [(0usize, 3u8, 500_000u64), (1, 5, 250_000)];

    // Rollover 1: race 13 (winner 7) -> jackpot 750_000.
    let (_seed, winner13, race13, bets13) =
        run_race_to_base(&mut svm, &payer, &bettors, 13, &two_bets);
    assert_eq!(winner13, 7, "flow-pinned winner for race 13");
    let init = init_jackpot_tx(&payer, svm.latest_blockhash_for(base));
    send_tx(&mut svm, base, init, "init_jackpot");
    let jackpot_reserve = jackpot_lamports(&svm, base);
    settle_and_resync(&mut svm, 13, race13, &bets13, &payer);
    assert_eq!(jackpot_amount(&svm, base), 750_000, "first rollover lands");

    // Rollover 2: race 15 (flow-pinned winner 0; bets on 3 and 5) ->
    // jackpot 1_500_000.
    let (_seed, winner15, race15, bets15) =
        run_race_to_base(&mut svm, &payer, &bettors, 15, &two_bets);
    assert_eq!(winner15, 0, "flow-pinned winner for race 15");
    settle_and_resync(&mut svm, 15, race15, &bets15, &payer);
    let race15_address = as_address(race15);
    assert_eq!(
        account_u64(&svm, base, &race15_address, WINNING_STAKE_OFFSET),
        0,
        "race 15 also had no winning bettor"
    );
    assert_eq!(
        account_u64(&svm, base, &race15_address, JACKPOT_ADDED_OFFSET),
        0,
        "a rolled-over race receives nothing from the jackpot"
    );
    assert_eq!(
        jackpot_amount(&svm, base),
        1_500_000,
        "two rolled-over pots must accumulate"
    );
    assert_eq!(
        jackpot_lamports(&svm, base),
        jackpot_reserve + 1_500_000,
        "jackpot lamports must equal reserve + both pots"
    );

    // And the second race's claims reject with RolledOver too.
    let before = balance(&svm, &a);
    let claim = claim_payout_tx(15, race15, &a, svm.latest_blockhash_for(base));
    expect_custom_err(&mut svm, base, claim, ERR_ROLLED_OVER, "claim on second rollover race");
    assert_eq!(balance(&svm, &a), before - FEE);

    println!("jackpot accumulation OK: 750000 + 750000 = 1500000 across two rollovers");
}

// Step 12A, case (e): a DEAD HEAT race settles on the sudden-death
// sprint winner — first with an empty jackpot, then with a funded
// one. The test searches deterministic full-field races (one bettor
// per horse, 100_000 each) until the oracle produces a dead heat;
// the flow sequence is fixed, so the search finds the same races on
// every run. In a full-field race the final winner's backer is always
// its sole backer (W = 100_000), so a claim pays the whole
// distributable pot exactly.
#[test]
fn dead_heat_sprint_winner_settles_with_and_without_jackpot() {
    let payer = Keypair::new();
    let bettor_kps: Vec<Keypair> = (0..8).map(|_| Keypair::new()).collect();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "dead_heat",
        program_address(),
        &payer,
        50 * LAMPORTS_PER_SOL,
    );
    for kp in &bettor_kps {
        airdrop(&mut svm, &kp.pubkey(), 10 * LAMPORTS_PER_SOL);
    }
    let bettors: Vec<&Keypair> = bettor_kps.iter().collect();
    let base = TransactionTarget::Base;
    let init = init_jackpot_tx(&payer, svm.latest_blockhash_for(base));
    send_tx(&mut svm, base, init, "init_jackpot");

    let full_field: Vec<(usize, u8, u64)> =
        (0..8).map(|i| (i, i as u8, 100_000)).collect();

    // Search full-field races from `start_rid` until one is a dead
    // heat; returns (race id, seed, outcome) with the race still
    // delegated in the ER.
    fn find_dead_heat(
        svm: &mut MagicSVM,
        payer: &Keypair,
        bettors: &[&Keypair],
        start_rid: u64,
        full_field: &[(usize, u8, u64)],
    ) -> (u64, [u8; 32], dead_heat::RaceOutcome) {
        let mut rid = start_rid;
        loop {
            let (seed, stored) = run_race_to_revealed(svm, payer, bettors, rid, full_field);
            let outcome = dead_heat::derive_race_outcome(&seed);
            assert_eq!(
                stored, outcome.winning_horse,
                "stored winner must always match the v2 derivation"
            );
            if outcome.dead_heat {
                return (rid, seed, outcome);
            }
            rid += 1;
            assert!(rid < start_rid + 40, "no dead heat in 40 deterministic races");
        }
    }

    // Bring a found race back to base and return its bet PDAs.
    fn bring_to_base(
        svm: &mut MagicSVM,
        payer: &Keypair,
        bettors: &[&Keypair],
        rid: u64,
    ) -> (Pubkey, Vec<Pubkey>) {
        let race = race_pda_rid(rid);
        let bet_pdas: Vec<Pubkey> = bettors
            .iter()
            .map(|b| bet_pda(race, as_pubkey(&b.pubkey())))
            .collect();
        undelegate_race_and_bets(svm, rid, race, &bet_pdas, payer);
        (race, bet_pdas)
    }

    // The backer of the OTHER finalist (the tied horse that lost the
    // sprint) must be rejected as a non-winning bet: settlement pays
    // the sprint winner only, never both finalists.
    fn assert_other_finalist_rejected(
        svm: &mut MagicSVM,
        rid: u64,
        race: Pubkey,
        bettors: &[&Keypair],
        seed: &[u8; 32],
        outcome: dead_heat::RaceOutcome,
    ) {
        let base = TransactionTarget::Base;
        let w1 = dead_heat::winning_horse_from_seed(seed);
        let other = if outcome.winning_horse == w1 {
            outcome.tied_rival
        } else {
            w1
        };
        let loser = bettors[other as usize];
        let before = balance(svm, loser);
        let claim = claim_payout_tx(rid, race, loser, svm.latest_blockhash_for(base));
        expect_custom_err(svm, base, claim, ERR_NOT_WINNING_BET, "other finalist claim");
        assert_eq!(balance(svm, loser), before - FEE);
    }

    // --- phase 1: dead heat, empty jackpot ---------------------------
    let (rid1, seed1, outcome1) = find_dead_heat(&mut svm, &payer, &bettors, 51, &full_field);
    let (race1, bets1) = bring_to_base(&mut svm, &payer, &bettors, rid1);
    let race1_address = as_address(race1);
    let data1 = race_data(&svm, base, &race1_address);
    assert_eq!(data1[DEAD_HEAT_FLAG_OFFSET], 1, "dead-heat flag must be stored on the race");
    assert_eq!(
        data1[TIED_RIVAL_OFFSET], outcome1.tied_rival,
        "tied rival must be stored on the race"
    );
    assert_eq!(data1[WINNING_HORSE_OFFSET], outcome1.winning_horse);
    settle_and_resync(&mut svm, rid1, race1, &bets1, &payer);
    assert_eq!(
        account_u64(&svm, base, &race1_address, JACKPOT_ADDED_OFFSET),
        0,
        "jackpot was empty for the first dead-heat race"
    );
    let winner1 = bettors[outcome1.winning_horse as usize];
    let before = balance(&svm, winner1);
    let claim = claim_payout_tx(rid1, race1, winner1, svm.latest_blockhash_for(base));
    send_tx(&mut svm, base, claim, "claim_payout (dead heat, no jackpot)");
    assert_eq!(
        balance(&svm, winner1),
        before + 800_000 - FEE,
        "sprint winner's sole backer takes the whole 800_000 pot"
    );
    resync_undelegated(&mut svm, &[race1, bets1[outcome1.winning_horse as usize]]);
    assert_other_finalist_rejected(&mut svm, rid1, race1, &bettors, &seed1, outcome1);

    // --- phase 2: fund the jackpot with a rollover -------------------
    // Feeder races: bets only on horses 0 (120_000) and 1 (80_000).
    // The first whose winner is any other horse rolls 200_000 in.
    let mut rid2 = rid1 + 1;
    loop {
        let (seed, _stored) = run_race_to_revealed(
            &mut svm,
            &payer,
            &bettors,
            rid2,
            &[(0, 0, 120_000), (1, 1, 80_000)],
        );
        if dead_heat::derive_race_outcome(&seed).winning_horse > 1 {
            let (race2, bets2) = bring_to_base(&mut svm, &payer, &bettors[..2], rid2);
            settle_and_resync(&mut svm, rid2, race2, &bets2, &payer);
            break;
        }
        rid2 += 1;
        assert!(rid2 < rid1 + 41, "no rollover feeder race in 40 tries");
    }
    assert_eq!(jackpot_amount(&svm, base), 200_000, "feeder rollover must fund the jackpot");

    // --- phase 3: dead heat, funded jackpot --------------------------
    let (rid3, seed3, outcome3) =
        find_dead_heat(&mut svm, &payer, &bettors, rid2 + 1, &full_field);
    let (race3, bets3) = bring_to_base(&mut svm, &payer, &bettors, rid3);
    let race3_address = as_address(race3);
    let data3 = race_data(&svm, base, &race3_address);
    assert_eq!(data3[DEAD_HEAT_FLAG_OFFSET], 1, "dead-heat flag must be stored on the race");
    assert_eq!(data3[TIED_RIVAL_OFFSET], outcome3.tied_rival);
    settle_and_resync(&mut svm, rid3, race3, &bets3, &payer);
    assert_eq!(
        account_u64(&svm, base, &race3_address, JACKPOT_ADDED_OFFSET),
        200_000,
        "the funded jackpot must be added to the dead-heat race's pot"
    );
    assert_eq!(jackpot_amount(&svm, base), 0, "jackpot drains into the dead-heat race");
    let winner3 = bettors[outcome3.winning_horse as usize];
    let before = balance(&svm, winner3);
    let claim = claim_payout_tx(rid3, race3, winner3, svm.latest_blockhash_for(base));
    send_tx(&mut svm, base, claim, "claim_payout (dead heat, with jackpot)");
    assert_eq!(
        balance(&svm, winner3),
        before + 1_000_000 - FEE,
        "sprint winner's sole backer takes pot 800_000 + jackpot 200_000"
    );
    resync_undelegated(&mut svm, &[race3, bets3[outcome3.winning_horse as usize]]);
    assert_other_finalist_rejected(&mut svm, rid3, race3, &bettors, &seed3, outcome3);

    println!(
        "dead-heat settle OK: race {rid1} sprint winner {} (rival {}), race {rid3} sprint winner {} paid with jackpot",
        outcome1.winning_horse, outcome1.tied_rival, outcome3.winning_horse
    );
}
// Step 7c — trophy: a paid winner mints a real Metaplex Core asset.
//
// The real mainnet mpl-core program binary is vendored as a fixture
// (tests/fixtures/mpl-core.so, dumped from CoREENxT6tW…) and loaded into
// the harness, so the CreateV2 CPI in `claim_trophy` executes for real.
//
//   base: loser C claims trophy            -> NotWinningBet (6012)
//   base: winner B claims trophy pre-payout -> PayoutNotClaimed (6015)
//   base: B claims payout, then trophy      -> asset minted to B
//   base: B claims trophy again             -> TrophyAlreadyClaimed (6016)
//   base: winner D claims payout + trophy   -> second asset minted to D
#[test]
fn dead_heat_trophy_mints_core_asset_for_paid_winner() {
    let mut s = race_to_locked_revealed_undelegated();
    s.svm
        .add_program_from_file(as_address(dead_heat::MPL_CORE_ID), mpl_core_program_path())
        .expect("mpl-core program fixture");
    let base = TransactionTarget::Base;

    let init_jackpot = init_jackpot_tx(&s.payer, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, init_jackpot, "init_jackpot");

    let settle = settle_race_tx(
        RACE_ID,
        s.race,
        &s.bets,
        &s.payer,
        s.svm.latest_blockhash_for(base),
    );
    send_tx(&mut s.svm, base, settle, "settle_race");
    resync_undelegated(&mut s.svm, &[s.race, s.bets[0], s.bets[1], s.bets[2], s.bets[3]]);

    // --- loser cannot claim a trophy --------------------------------------
    let loser_trophy = claim_trophy_tx(RACE_ID, s.race, &s.c, s.svm.latest_blockhash_for(base));
    expect_custom_err(
        &mut s.svm,
        base,
        loser_trophy,
        ERR_NOT_WINNING_BET,
        "loser trophy claim",
    );

    // --- winner must claim the payout first ---------------------------------
    let early_trophy = claim_trophy_tx(RACE_ID, s.race, &s.b, s.svm.latest_blockhash_for(base));
    expect_custom_err(
        &mut s.svm,
        base,
        early_trophy,
        ERR_PAYOUT_NOT_CLAIMED,
        "trophy before payout",
    );

    // --- B: payout, then trophy ----------------------------------------------
    let claim_b = claim_payout_tx(RACE_ID, s.race, &s.b, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, claim_b, "claim_payout (B)");
    resync_undelegated(&mut s.svm, &[s.race, s.bets[1]]);
    let trophy_b = claim_trophy_tx(RACE_ID, s.race, &s.b, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, trophy_b, "claim_trophy (B)");
    resync_undelegated(&mut s.svm, &[s.bets[1]]);

    let b_pubkey = as_pubkey(&s.b.pubkey());
    let asset_b = trophy_asset_pda(s.race, b_pubkey);
    let asset_account = s
        .svm
        .get_account_for(base, &as_address(asset_b))
        .expect("trophy asset account must exist after claim_trophy");
    assert_eq!(
        asset_account.owner,
        as_address(dead_heat::MPL_CORE_ID),
        "the asset must be owned by the Metaplex Core program"
    );
    // mpl-core BaseAssetV1 layout (0.12.1, borsh): key(1) | owner(32) |
    // update_authority variant (1 = Address) + address(32) | name | uri.
    let data = &asset_account.data;
    assert_eq!(data[0], 1, "asset key must be AssetV1");
    assert_eq!(
        &data[1..33],
        b_pubkey.as_ref(),
        "asset owner must be the winning bettor"
    );
    assert_eq!(data[33], 1, "update authority must be an Address");
    assert_eq!(
        &data[34..66],
        trophy_authority_pda().as_ref(),
        "update authority must be the program's trophy authority PDA"
    );
    let name_len = u32::from_le_bytes(data[66..70].try_into().unwrap()) as usize;
    let name = String::from_utf8(data[70..70 + name_len].to_vec()).unwrap();
    assert_eq!(name, "DEAD HEAT Race 1 Winner");
    let bet_b = s
        .svm
        .get_account_for(base, &as_address(s.bets[1]))
        .expect("bet B");
    assert_eq!(bet_b.data[BET_TROPHY_OFFSET], 1, "B's bet must be marked trophy-claimed");

    // --- second trophy for the same bet -> rejected -----------------------------
    let trophy_b2 = claim_trophy_tx(RACE_ID, s.race, &s.b, s.svm.latest_blockhash_for(base));
    expect_custom_err(
        &mut s.svm,
        base,
        trophy_b2,
        ERR_TROPHY_ALREADY_CLAIMED,
        "double trophy claim",
    );

    // --- D: payout + trophy, a distinct asset --------------------------------------
    let claim_d = claim_payout_tx(RACE_ID, s.race, &s.d, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, claim_d, "claim_payout (D)");
    resync_undelegated(&mut s.svm, &[s.race, s.bets[3]]);
    let trophy_d = claim_trophy_tx(RACE_ID, s.race, &s.d, s.svm.latest_blockhash_for(base));
    send_tx(&mut s.svm, base, trophy_d, "claim_trophy (D)");
    resync_undelegated(&mut s.svm, &[s.bets[3]]);
    let asset_d = trophy_asset_pda(s.race, as_pubkey(&s.d.pubkey()));
    assert_ne!(asset_b, asset_d, "each winning bet gets its own trophy asset");
    assert!(
        s.svm.get_account_for(base, &as_address(asset_d)).is_some(),
        "D's trophy asset must exist"
    );

    println!(
        "trophy OK: Core asset {} minted to B (name '{name}'), second asset to D",
        asset_b
    );
}

