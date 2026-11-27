use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::{Bet, DeadHeatError, Race, RaceState, BET_SEED, NUM_HORSES, RACE_SEED};

/// Open a bet position for the Ephemeral Rollup flow, mirroring the official
/// binary-prediction example's split: the `Bet` account is created and funded
/// on the BASE layer first (the bettor's stake moves into the Bet account
/// itself, which custodies it), then the account is delegated, and the bet is
/// applied into the race's tote inside the ER via `apply_bet`.
///
/// Unlike `place_bet` (the base-layer one-shot bet), this does NOT touch the
/// race's `total_pot` — that happens in `apply_bet` inside the ER.
#[derive(Accounts)]
#[instruction(race_id: u64, horse: u8, amount: u64)]
pub struct OpenBet<'info> {
    #[account(
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
    #[account(
        init,
        payer = bettor,
        space = 8 + Bet::INIT_SPACE,
        seeds = [BET_SEED, race.key().as_ref(), bettor.key().as_ref()],
        bump
    )]
    pub bet: Account<'info, Bet>,
    #[account(mut)]
    pub bettor: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<OpenBet>, _race_id: u64, horse: u8, amount: u64) -> Result<()> {
    require!(horse < NUM_HORSES, DeadHeatError::InvalidHorse);
    require!(amount > 0, DeadHeatError::ZeroAmount);
    require!(
        ctx.accounts.race.state == RaceState::Betting,
        DeadHeatError::RaceNotOpen
    );

    // The stake moves into the Bet account itself, which custodies it until
    // `apply_bet` moves it into the race (pot) account inside the ER.
    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.key(),
            system_program::Transfer {
                from: ctx.accounts.bettor.to_account_info(),
                to: ctx.accounts.bet.to_account_info(),
            },
        ),
        amount,
    )?;

    let bet = &mut ctx.accounts.bet;
    bet.race = ctx.accounts.race.key();
    bet.bettor = ctx.accounts.bettor.key();
    bet.horse = horse;
    bet.amount = amount;
    bet.applied = false;
    bet.claimed = false;
    bet.trophy_claimed = false;
    bet.bump = ctx.bumps.bet;

    msg!(
        "Bet opened: {} lamports on horse {} (to be applied in the ER)",
        amount,
        horse
    );
    Ok(())
}
