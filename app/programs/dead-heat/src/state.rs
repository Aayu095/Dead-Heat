use anchor_lang::prelude::*;

use crate::{DEAD_HEAT_MOD, NUM_HORSES};

/// Lifecycle of a race. Settlement (locking, winner, payout math) lands in a
/// later build step; for now races are created in `Betting` and bets are
/// only accepted while a race is in that state.
#[derive(
    AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace,
)]
pub enum RaceState {
    Betting,
    Locked,
    Settled,
}

/// One race's tote state. PDA seeds: [RACE_SEED, race_id.to_le_bytes()].
/// The account also custodies the pot: bets transfer lamports into it.
#[account]
#[derive(InitSpace)]
pub struct Race {
    pub race_id: u64,
    pub state: RaceState,
    /// Sum of all bet amounts, in lamports. Mirrors the lamports held by
    /// this account on top of its rent-exempt reserve.
    pub total_pot: u64,
    /// Winning horse index, derived from the revealed seed by
    /// `winning_horse_from_seed`; meaningful only once `seed_revealed`.
    pub winning_horse: u8,
    /// Commitment to this race's VRF request, written by `lock_race`
    /// *before* the randomness exists: sha256 of the request's caller seed
    /// bound to this race's PDA. The caller seed is not the secret — the
    /// oracle's output is unpredictable regardless — but the commitment
    /// makes the exact request that was fired for this race auditable
    /// after the reveal.
    pub seed_commit: [u8; 32],
    /// The revealed VRF randomness for this race, written by the VRF
    /// callback (`callback_lock_race`). All zeros until `seed_revealed`.
    /// Bettors cannot know this value before betting closes: it is only
    /// produced by the oracle after `lock_race` has ended the Betting
    /// state.
    pub seed: [u8; 32],
    /// True once the VRF callback has stored the revealed seed. Guards
    /// against a second callback overwriting the result.
    pub seed_revealed: bool,
    /// Unix timestamp at which the betting window ends and the crank may
    /// lock this race (`crank_lock_race`). Set by `initialize_race` from
    /// its betting-window argument; 0 means no scheduled lock — the race
    /// can then only be locked manually via `lock_race`.
    pub betting_closes_at: i64,
    /// How many bets have been applied into this race's tote (incremented
    /// by `apply_bet` and by the base-layer `place_bet`, which applies by
    /// construction). `settle_race` requires exactly this many Bet
    /// accounts as remaining accounts, so the payout basis it records is
    /// provably computed over the complete set of applied bets — an
    /// omitted bet account makes settlement fail, not mis-pay.
    pub bets_applied: u32,
    /// Payout basis recorded by `settle_race`: the sum of applied stakes
    /// that backed the winning horse. Together with `total_pot` and
    /// `jackpot_added` (both final once the race is Settled) this fully
    /// determines every payout: a winning bet of `stake` pays
    /// `stake * (total_pot + jackpot_added) / total_winning_stake`
    /// (see `pari_mutuel_payout`). Zero until the race is Settled; a
    /// Settled race with `total_winning_stake == 0` had NO applied bet
    /// on the winner — its pot was rolled into the Golden Jackpot at
    /// settle time and claims against it are rejected (`RolledOver`).
    pub total_winning_stake: u64,
    /// True when this race's seed produced a DEAD HEAT: the primary
    /// winner and `tied_rival` tied at the line and the stored
    /// `winning_horse` is the winner of the sudden-death sprint between
    /// them (see `derive_race_outcome`). Set by the VRF callback;
    /// meaningful only once `seed_revealed`.
    pub dead_heat: bool,
    /// The horse that tied with the primary winner in a dead heat and
    /// ran the sudden-death sprint against it. Deterministically
    /// derived from the seed by `derive_race_outcome` (never equal to
    /// the primary winner); meaningful only when `dead_heat` is true.
    pub tied_rival: u8,
    /// Golden Jackpot lamports moved into this race by `settle_race`
    /// (settlement v2): when the race has winning bettors, the entire
    /// jackpot balance joins the distributable pot and is recorded
    /// here, so claims pay out of `total_pot + jackpot_added`. Zero
    /// for races settled while the jackpot was empty, and for races
    /// that themselves rolled over (their pot went the other way).
    pub jackpot_added: u64,
    pub bump: u8,
}

/// The Golden Jackpot: a singleton PDA (seeds: [JACKPOT_SEED]) that
/// accumulates race pots and pays them forward. Created once by the
/// operator via `init_jackpot`.
///
/// The account's lamports ARE the jackpot: `amount` mirrors the
/// lamports held on top of the account's rent-exempt reserve — the
/// same accounting convention as `Race.total_pot`. `settle_race` is
/// the only instruction that moves the balance: a race nobody won
/// rolls its whole pot in; the next race with winning bettors drains
/// the whole balance into its pot (recorded as that race's
/// `jackpot_added`).
#[account]
#[derive(InitSpace)]
pub struct Jackpot {
    /// Jackpot balance in lamports (the lamports this account holds
    /// above its rent-exempt reserve).
    pub amount: u64,
    pub bump: u8,
}

/// Deterministically derive the winning horse index (`0..NUM_HORSES`) from
/// a revealed VRF seed. Pure function of the seed: anyone can recompute
/// the winner from the on-chain seed and audit the result.
///
/// Derivation: interpret the first 8 seed bytes as a little-endian `u64`
/// and reduce modulo `NUM_HORSES`. Because `NUM_HORSES` is 8 and 8 divides
/// 2^64 exactly, this is perfectly uniform — every horse is equally
/// likely for a uniform seed. (Weighted-by-odds derivation arrives with
/// the bots/settlement step.)
pub fn winning_horse_from_seed(seed: &[u8; 32]) -> u8 {
    let n = u64::from_le_bytes(seed[..8].try_into().expect("seed is 32 bytes"));
    (n % NUM_HORSES as u64) as u8
}

/// The full race outcome derived from a revealed seed (winner
/// derivation v2 — the DEAD HEAT / sudden-death-sprint rule). Pure
/// function of the seed; the VRF callback stores all three fields on
/// the race. This spec is the contract the client race simulation
/// mirrors byte-for-byte:
///
/// 1. **Primary winner** `w1 = winning_horse_from_seed(seed)` — seed
///    bytes 0..8 as LE u64, mod 8. UNCHANGED from derivation v1.
/// 2. **Tie check**: the race is a DEAD HEAT iff
///    `seed[8] % DEAD_HEAT_MOD == 0` (DEAD_HEAT_MOD = 5, so ≈20% of
///    races). Non-dead-heat races end here: the winner is `w1`,
///    exactly as under v1.
/// 3. **Tied rival** (dead heats only): `r = (seed bytes 9..17 as LE
///    u64) mod 8`. If `r == w1`, then
///    `r = (w1 + 1 + (seed[17] % 7)) mod 8` — the offset is in 1..=7,
///    so the rival is deterministic and NEVER equals `w1`.
/// 4. **Sudden-death sprint**: the two tied horses sprint and the
///    stored winner is `w1` if `(seed bytes 17..25 as LE u64) % 2 ==
///    0`, else the rival `r`. Settlement always pays against this
///    single stored winner — a dead heat never creates two payout
///    winners.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RaceOutcome {
    /// The race's final winner: the primary winner, or the
    /// sudden-death sprint winner when `dead_heat` is true.
    pub winning_horse: u8,
    /// True when the seed produced a dead heat (see step 2 above).
    pub dead_heat: bool,
    /// The tied rival (see step 3); meaningful only when `dead_heat`.
    pub tied_rival: u8,
}

/// Derive the full race outcome from a revealed VRF seed. See
/// `RaceOutcome` for the exact byte-level spec.
pub fn derive_race_outcome(seed: &[u8; 32]) -> RaceOutcome {
    let w1 = winning_horse_from_seed(seed);
    let dead_heat = seed[8] % DEAD_HEAT_MOD == 0;
    let rival_raw =
        u64::from_le_bytes(seed[9..17].try_into().expect("seed is 32 bytes"));
    let mut rival = (rival_raw % NUM_HORSES as u64) as u8;
    if rival == w1 {
        rival = (w1 + 1 + (seed[17] % 7)) % NUM_HORSES;
    }
    let winning_horse = if !dead_heat {
        w1
    } else {
        let sprint =
            u64::from_le_bytes(seed[17..25].try_into().expect("seed is 32 bytes"));
        if sprint % 2 == 0 {
            w1
        } else {
            rival
        }
    };
    RaceOutcome {
        winning_horse,
        dead_heat,
        tied_rival: rival,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_with_first_u64(n: u64) -> [u8; 32] {
        let mut seed = [0u8; 32];
        seed[..8].copy_from_slice(&n.to_le_bytes());
        seed
    }

    #[test]
    fn winner_known_vectors() {
        assert_eq!(winning_horse_from_seed(&[0u8; 32]), 0);
        assert_eq!(winning_horse_from_seed(&seed_with_first_u64(1)), 1);
        assert_eq!(winning_horse_from_seed(&seed_with_first_u64(5)), 5);
        assert_eq!(winning_horse_from_seed(&seed_with_first_u64(7)), 7);
        // 8 wraps back to horse 0.
        assert_eq!(winning_horse_from_seed(&seed_with_first_u64(8)), 0);
        assert_eq!(winning_horse_from_seed(&seed_with_first_u64(255)), 7);
        // 2^64 - 1 ≡ 7 (mod 8): the top of the range maps to the last horse.
        assert_eq!(winning_horse_from_seed(&[0xFFu8; 32]), 7);
        assert_eq!(winning_horse_from_seed(&seed_with_first_u64(u64::MAX - 1)), 6);
    }

    #[test]
    fn winner_ignores_bytes_beyond_the_first_eight() {
        let mut a = seed_with_first_u64(3);
        let mut b = seed_with_first_u64(3);
        a[31] = 0xAA;
        b[31] = 0x55;
        a[8] = 1;
        b[8] = 2;
        assert_eq!(winning_horse_from_seed(&a), winning_horse_from_seed(&b));
    }

    #[test]
    fn payout_proportional_and_exact_when_divisible() {
        // Pot 1_650_000, winning stake 900_000: a 600_000 winner takes
        // exactly 1_100_000 and a 300_000 winner exactly 550_000 — the
        // whole pot, no dust.
        assert_eq!(pari_mutuel_payout(600_000, 1_650_000, 900_000), 1_100_000);
        assert_eq!(pari_mutuel_payout(300_000, 1_650_000, 900_000), 550_000);
        // Sole winner takes the entire pot.
        assert_eq!(pari_mutuel_payout(700_000, 1_234_567, 700_000), 1_234_567);
    }

    #[test]
    fn payout_floors_and_dust_stays_below_one_lamport_per_winner() {
        // Pot 1_583_333, winning stake 833_333 (stakes 500_000 + 333_333):
        // exact shares are 950_000.18… and 633_332.64…, flooring to
        // 950_000 and 633_332 — combined dust exactly 1 lamport.
        let a = pari_mutuel_payout(500_000, 1_583_333, 833_333);
        let b = pari_mutuel_payout(333_333, 1_583_333, 833_333);
        assert!(a + b <= 1_583_333, "payouts must never exceed the pot");
        assert!(1_583_333 - (a + b) < 2, "dust < 1 lamport per winning bet");

        // Three winners of 1 lamport each sharing a 10-lamport pot: each
        // exact share is 3.33…, each payout 3, dust = 1 (< 3 winners).
        let each = pari_mutuel_payout(1, 10, 3);
        assert_eq!(each, 3);
        assert_eq!(10 - 3 * each, 1);
    }

    #[test]
    fn payout_never_exceeds_pot_for_random_inputs() {
        // Deterministic sweep (splitmix64): for random pots and winner
        // sets, the sum of floored payouts never exceeds the pot and the
        // dust is always < the number of winning bets.
        let mut state = 0xDEAD_BEEF_CAFE_F00Du64;
        let mut next = move || {
            state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^= z >> 31;
            z
        };
        for _ in 0..2_000 {
            let winners = (next() % 7 + 1) as usize;
            let stakes: Vec<u64> = (0..winners).map(|_| next() % 1_000_000 + 1).collect();
            let winning_stake: u64 = stakes.iter().sum();
            let losers: u64 = next() % 1_000_000;
            let pot = winning_stake + losers;
            let paid: u64 = stakes
                .iter()
                .map(|&s| pari_mutuel_payout(s, pot, winning_stake))
                .sum();
            assert!(paid <= pot, "paid {paid} > pot {pot}");
            assert!(pot - paid < winners as u64, "dust {} >= winners {winners}", pot - paid);
        }
    }

    #[test]
    fn winner_is_deterministic_and_in_range() {
        // Deterministic pseudo-random seeds (splitmix64) — the derivation
        // must be stable and always land on a valid horse, with every
        // horse reachable.
        let mut state = 0x1234_5678_9ABC_DEF0u64;
        let mut seen = [false; NUM_HORSES as usize];
        for _ in 0..8_000 {
            state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^= z >> 31;
            let seed = seed_with_first_u64(z);
            let w1 = winning_horse_from_seed(&seed);
            let w2 = winning_horse_from_seed(&seed);
            assert_eq!(w1, w2, "derivation must be deterministic");
            assert!(w1 < NUM_HORSES, "winner {w1} out of range");
            seen[w1 as usize] = true;
        }
        assert!(seen.iter().all(|&s| s), "every horse must be reachable");
    }

    /// Build a full 32-byte seed from four splitmix64 outputs (the
    /// derivation v2 reads bytes well beyond the first eight, so the
    /// sweeps below need entropy across the whole seed).
    fn full_random_seed(state: &mut u64) -> [u8; 32] {
        let mut seed = [0u8; 32];
        for chunk in seed.chunks_exact_mut(8) {
            *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = *state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^= z >> 31;
            chunk.copy_from_slice(&z.to_le_bytes());
        }
        seed
    }

    #[test]
    fn outcome_known_vectors() {
        // All-zero seed: w1 = 0; byte 8 = 0 -> dead heat; rival raw = 0
        // == w1, adjusted to (0 + 1 + 0) % 8 = 1; sprint value 0 (even)
        // -> the primary winner takes the sprint.
        let out = derive_race_outcome(&[0u8; 32]);
        assert_eq!(
            out,
            RaceOutcome {
                winning_horse: 0,
                dead_heat: true,
                tied_rival: 1
            }
        );

        // Byte 8 = 3 (3 % 5 != 0): no dead heat, winner is w1 exactly
        // as under derivation v1.
        let mut seed = seed_with_first_u64(5);
        seed[8] = 3;
        let out = derive_race_outcome(&seed);
        assert!(!out.dead_heat);
        assert_eq!(out.winning_horse, 5);

        // Dead heat with a distinct rival: w1 = 2, byte 8 = 10
        // (10 % 5 == 0), rival bytes 9..17 = 3 -> rival 3; sprint
        // bytes 17..25 = 0 (even) -> w1 wins the sprint.
        let mut seed = seed_with_first_u64(2);
        seed[8] = 10;
        seed[9] = 3;
        let out = derive_race_outcome(&seed);
        assert_eq!(
            out,
            RaceOutcome {
                winning_horse: 2,
                dead_heat: true,
                tied_rival: 3
            }
        );

        // Same tie, but the sprint value is odd (byte 17 = 1) -> the
        // rival wins the sudden-death sprint and is the stored winner.
        seed[17] = 1;
        let out = derive_race_outcome(&seed);
        assert_eq!(
            out,
            RaceOutcome {
                winning_horse: 3,
                dead_heat: true,
                tied_rival: 3
            }
        );

        // Rival adjustment: w1 = 4 and the raw rival is also 4, so the
        // rival is pushed to (4 + 1 + (9 % 7)) % 8 = 7; the sprint
        // value (byte 17 = 9, odd) hands the win to the rival.
        let mut seed = seed_with_first_u64(4);
        seed[8] = 0;
        seed[9] = 4;
        seed[17] = 9;
        let out = derive_race_outcome(&seed);
        assert_eq!(
            out,
            RaceOutcome {
                winning_horse: 7,
                dead_heat: true,
                tied_rival: 7
            }
        );
    }

    #[test]
    fn outcome_sweep_matches_spec() {
        // 8,000 full-entropy seeds: dead heats must land in a sane
        // band around the designed 20%, the rival must never equal
        // the primary winner, the stored winner must always be one of
        // the two finalists, and non-dead-heat races must reproduce
        // derivation v1 (the old rule) exactly.
        let mut state = 0x0BAD_5EED_0BAD_5EEDu64;
        let mut dead_heats = 0usize;
        for _ in 0..8_000 {
            let seed = full_random_seed(&mut state);
            let w1 = winning_horse_from_seed(&seed);
            let out = derive_race_outcome(&seed);
            assert_eq!(out, derive_race_outcome(&seed), "must be deterministic");
            assert!(out.winning_horse < NUM_HORSES);
            assert_ne!(out.tied_rival, w1, "rival must never equal w1");
            if out.dead_heat {
                dead_heats += 1;
                assert!(
                    out.winning_horse == w1 || out.winning_horse == out.tied_rival,
                    "sprint winner must be one of the two finalists"
                );
            } else {
                assert_eq!(
                    out.winning_horse, w1,
                    "non-dead-heat winner must equal the v1 rule exactly"
                );
            }
        }
        assert!(
            (1_360..=1_840).contains(&dead_heats),
            "dead-heat frequency {dead_heats}/8000 outside the 17-23% band around 20%"
        );
    }
}

/// A single bettor's position in a race.
/// PDA seeds: [BET_SEED, race.key(), bettor.key()] — one bet per bettor
/// per race at this step (a second bet from the same bettor fails on init).
#[account]
#[derive(InitSpace)]
pub struct Bet {
    pub race: Pubkey,
    pub bettor: Pubkey,
    pub horse: u8,
    pub amount: u64,
    /// Set once the bet has been applied into the race's tote by `apply_bet`
    /// (the ER-side half of the bet flow; see `open_bet`). Bets placed via
    /// the base-layer `place_bet` are applied immediately by construction and
    /// also carry `applied = true`.
    pub applied: bool,
    /// Set by `claim_payout` once this bet's payout has been paid to the
    /// bettor. A second claim is rejected, so a Bet PDA can be paid at
    /// most once. Only meaningful for applied bets on a Settled race.
    pub claimed: bool,
    /// Set by `claim_trophy` once the winning bettor has minted this
    /// bet's trophy collectible. One trophy per Bet PDA, ever.
    pub trophy_claimed: bool,
    pub bump: u8,
}

/// The pari-mutuel payout for one winning bet, in lamports:
///
/// ```text
/// payout = floor(stake * total_pot / total_winning_stake)
/// ```
///
/// computed in u128 so the intermediate product cannot overflow for any
/// realistic pot. There is NO house rake: the whole pot is distributed
/// to winning bettors in proportion to their winning stakes. Since
/// settlement v2, `total_pot` here is the race's DISTRIBUTABLE pot —
/// the race's own `total_pot` plus any `jackpot_added` the settlement
/// moved in from the Golden Jackpot; the formula itself is unchanged.
///
/// DUST RULE: the division floors per bet, so the sum of all payouts is
/// at most `total_pot`, and the shortfall ("dust") is strictly less than
/// one lamport per winning bet. Dust is never swept or re-assigned: it
/// simply remains in the Race account (on top of its rent reserve) when
/// the race is over. No lamport is created (payouts are bounded by the
/// pot) and none is lost beyond this documented dust.
///
/// NO-WINNER EDGE CASE: when `total_winning_stake == 0`, no applied bet
/// backed the winning horse and this function must not be used (it would
/// divide by zero). Since settlement v2 there are no refunds in that
/// case: `settle_race` rolls the race's whole pot into the Golden
/// Jackpot instead, and `claim_payout` rejects claims against such a
/// race with `RolledOver`.
pub fn pari_mutuel_payout(stake: u64, total_pot: u64, total_winning_stake: u64) -> u64 {
    debug_assert!(total_winning_stake > 0, "rollover path handles the zero case");
    ((stake as u128 * total_pot as u128) / total_winning_stake as u128) as u64
}
