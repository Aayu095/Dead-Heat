use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::vrf_callback;

use crate::{
    derive_race_outcome, winning_horse_from_seed, DeadHeatError, Race, RaceState,
    RACE_SEED,
};

/// VRF callback for `lock_race` — invoked by the VRF oracle (via the
/// program identity PDA, enforced by the `#[vrf_callback]` macro) with
/// the randomness requested when the race locked.
///
/// Stores the revealed seed on the race and derives the full race
/// outcome from it (winner derivation v2, `derive_race_outcome`): the
/// primary winner, the dead-heat flag, the tied rival, and — for a
/// dead heat — the sudden-death sprint winner, which becomes the
/// stored `winning_horse` settlement pays against. The race stays
/// `Locked`: the transition to `Settled` and the payout math belong
/// to the settlement step. A second callback for the same race is
/// rejected, so the first revealed seed is final.
#[vrf_callback]
#[derive(Accounts)]
#[instruction(randomness: [u8; 32], race_id: u64)]
pub struct CallbackLockRace<'info> {
    #[account(
        mut,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
}

pub fn handler(
    ctx: Context<CallbackLockRace>,
    randomness: [u8; 32],
    race_id: u64,
) -> Result<()> {
    let race = &mut ctx.accounts.race;
    require!(
        race.state == RaceState::Locked,
        DeadHeatError::RaceNotLocked
    );
    require!(!race.seed_revealed, DeadHeatError::SeedAlreadyRevealed);

    race.seed = randomness;
    race.seed_revealed = true;
    let outcome = derive_race_outcome(&randomness);
    race.winning_horse = outcome.winning_horse;
    race.dead_heat = outcome.dead_heat;
    race.tied_rival = outcome.tied_rival;

    if outcome.dead_heat {
        msg!(
            "Race {} seed revealed; DEAD HEAT between horses {} and {} — sudden-death sprint winner {}",
            race_id,
            winning_horse_from_seed(&randomness),
            outcome.tied_rival,
            race.winning_horse
        );
    } else {
        msg!(
            "Race {} seed revealed; winning horse {}",
            race_id,
            race.winning_horse
        );
    }
    Ok(())
}
