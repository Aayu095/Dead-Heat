use anchor_lang::prelude::*;

/// PDA seed for a `Race` account: seeds = [RACE_SEED, race_id.to_le_bytes()]
pub const RACE_SEED: &[u8] = b"race";

/// PDA seed for a `Bet` account: seeds = [BET_SEED, race.key(), bettor.key()]
pub const BET_SEED: &[u8] = b"bet";

/// PDA seed for the singleton `Jackpot` account: seeds = [JACKPOT_SEED].
/// The Golden Jackpot accumulates the pots of races whose winner nobody
/// backed (see `settle_race`) and pays the whole balance into the next
/// race that does have winning bettors.
pub const JACKPOT_SEED: &[u8] = b"jackpot";

/// Dead-heat frequency knob for the winner derivation (see
/// `derive_race_outcome` in state.rs): a race is a DEAD HEAT — its two
/// front-runners tie at the line and a sudden-death sprint decides the
/// winner — iff `seed[8] % DEAD_HEAT_MOD == 0`. With 5, roughly one race
/// in five is a dead heat: tuned so the moment is visible in demos
/// rather than a rarity nobody ever sees.
pub const DEAD_HEAT_MOD: u8 = 5;

/// PDA seed for a trophy asset account: seeds =
/// [TROPHY_SEED, race.key(), bettor.key()] under THIS program — the same
/// (race, bettor) pair that identifies the winning `Bet` PDA, so there is
/// exactly one possible trophy asset per winning bet. The asset account is
/// created by Metaplex Core (see `claim_trophy`); our program signs for it
/// with these seeds, following the official gachapon example's ASSET_SEED
/// pattern.
pub const TROPHY_SEED: &[u8] = b"trophy";

/// PDA seed for the trophy collection's update authority: seeds =
/// [TROPHY_AUTHORITY_SEED] under this program. A program PDA (not a
/// wallet) holds update authority over every trophy asset, so trophy
/// metadata can only change through this program.
pub const TROPHY_AUTHORITY_SEED: &[u8] = b"trophy_authority";

/// The Metaplex Core program (same constant as the gachapon example).
pub const MPL_CORE_ID: Pubkey = pubkey!("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

/// Metadata URI written into every trophy asset.
///
/// === DEPLOY-TIME CONSTANT — set this before `anchor deploy` ===
///
/// At deploy time, replace `dead-heat-seven.vercel.app` with the public origin the
/// demo site is actually hosted on (scheme + host, no trailing slash),
/// e.g. `https://dead-heat.example.app`. The URI must then resolve to
/// the trophy metadata JSON that ships in this repo at
/// `client/public/trophy/trophy.json` (Vite copies `client/public/` to
/// the site root, so the hosted path is `<origin>/trophy/trophy.json`;
/// the JSON's image fields point at `<origin>/trophy/trophy.png` and
/// must be updated to the same origin). This is a shared, collection-
/// level metadata document: the per-race values (race id, winning
/// horse) are carried on-chain by the asset's Attributes plugin, which
/// `claim_trophy` writes at mint time. Deploy checklist: see README.md.
pub const TROPHY_URI: &str = "https://dead-heat-seven.vercel.app/trophy/trophy.json";

/// Metadata URI for a DEAD HEAT trophy — awarded when the race was a
/// dead heat decided by the sudden-death sprint (see
/// `derive_race_outcome`). `claim_trophy` writes this URI instead of
/// `TROPHY_URI` when the race's `dead_heat` flag is set. Same
/// deploy-time substitution rule as `TROPHY_URI`: the hosted file is
/// `client/public/trophy/trophy-deadheat.json` (site path
/// `<origin>/trophy/trophy-deadheat.json`), and its image fields point
/// at the same shared medallion image as the regular trophy.
pub const TROPHY_URI_DEAD_HEAT: &str =
    "https://dead-heat-seven.vercel.app/trophy/trophy-deadheat.json";

/// Number of horses in a race (valid horse indices are 0..NUM_HORSES).
pub const NUM_HORSES: u8 = 8;

/// The validator's crank-executor program. When the Ephemeral Rollup's task
/// scheduler executes a scheduled task, it CPIs the task's instructions with
/// exactly one PDA signer: the per-authority crank signer derived from this
/// program (see `crank_signer_pda`). No other signer is permitted in a
/// scheduled instruction.
pub const CRANK_PROGRAM_ID: Pubkey = pubkey!("Crank11111111111111111111111111111111111111");

/// Seed the crank signer PDA is derived with: seeds are
/// `[CRANK_SIGNER_SEED, authority]` under `CRANK_PROGRAM_ID`, where
/// `authority` is the account that scheduled the task.
pub const CRANK_SIGNER_SEED: &[u8] = b"crank-executor";

/// The only signer a crank-scheduled instruction may carry: the crank
/// executor's PDA for the given scheduling authority. `crank_lock_race`
/// requires its signer to be exactly this PDA, which is how the scheduled
/// instruction authenticates that it was invoked by the task scheduler and
/// not by an arbitrary caller.
pub fn crank_signer_pda(authority: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[CRANK_SIGNER_SEED, authority.as_ref()],
        &CRANK_PROGRAM_ID,
    )
    .0
}
