use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::{Bet, DeadHeatError, Race, RaceState, BET_SEED, NUM_HORSES, RACE_SEED};

#[derive(Accounts)]
#[instruction(race_id: u64, horse: u8, amount: u64)]
pub struct PlaceBet<'info> {
    #[account(
        mut,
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

pub fn handler(ctx: Context<PlaceBet>, race_id: u64, horse: u8, amount: u64) -> Result<()> {
    require!(horse < NUM_HORSES, DeadHeatError::InvalidHorse);
    require!(amount > 0, DeadHeatError::ZeroAmount);
    require!(
        ctx.accounts.race.state == RaceState::Betting,
        DeadHeatError::RaceNotOpen
    );

    // Move the stake into the race (pot) account.
    // Note: anchor-lang 1.0.2's CpiContext::new takes the program's Pubkey.
    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.key(),
            system_program::Transfer {
                from: ctx.accounts.bettor.to_account_info(),
                to: ctx.accounts.race.to_account_info(),
            },
        ),
        amount,
    )?;

    let bet = &mut ctx.accounts.bet;
    bet.race = ctx.accounts.race.key();
    bet.bettor = ctx.accounts.bettor.key();
    bet.horse = horse;
    bet.amount = amount;
    bet.applied = true;
    bet.claimed = false;
    bet.trophy_claimed = false;
    bet.bump = ctx.bumps.bet;

    let race = &mut ctx.accounts.race;
    race.total_pot = race
        .total_pot
        .checked_add(amount)
        .ok_or(DeadHeatError::PotOverflow)?;
    // A base-layer bet is applied by construction (see `Bet::applied`),
    // so it counts toward the settlement bet set.
    race.bets_applied = race
        .bets_applied
        .checked_add(1)
        .ok_or(DeadHeatError::PotOverflow)?;

    msg!(
        "Bet {} lamports on horse {} in race {} (pot now {})",
        amount,
        horse,
        race_id,
        race.total_pot
    );
    Ok(())
}
