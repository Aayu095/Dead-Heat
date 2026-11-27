use anchor_lang::prelude::*;

use crate::{Race, RaceState, RACE_SEED};

#[derive(Accounts)]
#[instruction(race_id: u64, betting_window_secs: i64)]
pub struct InitializeRace<'info> {
    #[account(
        init,
        payer = authority,
        space = 8 + Race::INIT_SPACE,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump
    )]
    pub race: Account<'info, Race>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx: Context<InitializeRace>,
    race_id: u64,
    betting_window_secs: i64,
) -> Result<()> {
    // The betting window is what the crank (`schedule_lock_race` /
    // `crank_lock_race`) times the automatic lock against. A non-positive
    // window disables the scheduled lock for this race (manual
    // `lock_race` only) and is recorded as 0.
    let betting_closes_at = if betting_window_secs > 0 {
        Clock::get()?
            .unix_timestamp
            .saturating_add(betting_window_secs)
    } else {
        0
    };

    let race = &mut ctx.accounts.race;
    race.race_id = race_id;
    race.state = RaceState::Betting;
    race.total_pot = 0;
    race.winning_horse = 0;
    race.seed_commit = [0u8; 32];
    race.seed = [0u8; 32];
    race.seed_revealed = false;
    race.betting_closes_at = betting_closes_at;
    race.bets_applied = 0;
    race.total_winning_stake = 0;
    race.dead_heat = false;
    race.tied_rival = 0;
    race.jackpot_added = 0;
    race.bump = ctx.bumps.race;
    msg!(
        "Race {} initialized (betting open, closes at {})",
        race_id,
        betting_closes_at
    );
    Ok(())
}
