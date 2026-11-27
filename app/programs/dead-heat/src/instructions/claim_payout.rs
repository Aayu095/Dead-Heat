use anchor_lang::prelude::*;

use crate::{
    pari_mutuel_payout, Bet, DeadHeatError, Race, RaceState, BET_SEED, RACE_SEED,
};

/// Claim one bet's share of a Settled race's pot (claim pattern: one
/// call per Bet PDA, made by the bettor, after `settle_race`).
///
/// Payout math (see `pari_mutuel_payout` for the full statement):
/// a winning bet of `stake` pays `floor(stake * (total_pot +
/// jackpot_added) / total_winning_stake)` — no house rake; per-bet
/// flooring leaves dust of < 1 lamport per winning bet in the Race
/// account forever. `jackpot_added` is the Golden Jackpot balance
/// `settle_race` moved into this race (zero when the jackpot was
/// empty).
///
/// Edge case — no applied bet backed the winning horse
/// (`total_winning_stake == 0`): the pot was NOT refunded; it rolled
/// into the Golden Jackpot at settle time (settlement v2), and every
/// claim against the race is rejected with `RolledOver`.
///
/// Runs on the base layer: it credits the bettor's wallet, which an ER
/// transaction cannot write. The bet is marked claimed before any
/// lamports move, and a second claim is rejected.
#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct ClaimPayout<'info> {
    #[account(
        mut,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
    #[account(
        mut,
        seeds = [BET_SEED, race.key().as_ref(), bettor.key().as_ref()],
        bump = bet.bump,
        constraint = bet.race == race.key() @ DeadHeatError::InvalidBetAccount,
        constraint = bet.bettor == bettor.key() @ DeadHeatError::InvalidBetAccount
    )]
    pub bet: Account<'info, Bet>,
    #[account(mut)]
    pub bettor: Signer<'info>,
}

pub fn handler(ctx: Context<ClaimPayout>, _race_id: u64) -> Result<()> {
    // Copy everything needed out of the accounts first; the bet is
    // mutated below.
    let (total_pot, jackpot_added, total_winning_stake, winning_horse) = {
        let race = &ctx.accounts.race;
        require!(
            race.state == RaceState::Settled,
            DeadHeatError::RaceNotSettled
        );
        (
            race.total_pot,
            race.jackpot_added,
            race.total_winning_stake,
            race.winning_horse,
        )
    };
    let (bet_horse, bet_amount) = {
        let bet = &ctx.accounts.bet;
        require!(bet.applied, DeadHeatError::BetNotApplied);
        require!(!bet.claimed, DeadHeatError::AlreadyClaimed);
        (bet.horse, bet.amount)
    };

    // A settled race with no winning stake rolled its pot into the
    // Golden Jackpot: nothing is claimable against it, by anyone.
    require!(total_winning_stake > 0, DeadHeatError::RolledOver);
    require!(bet_horse == winning_horse, DeadHeatError::NotWinningBet);
    let distributable_pot = total_pot
        .checked_add(jackpot_added)
        .ok_or(DeadHeatError::PotOverflow)?;
    let payout = pari_mutuel_payout(bet_amount, distributable_pot, total_winning_stake);

    // Mark claimed before moving lamports (checks-effects-interactions).
    ctx.accounts.bet.claimed = true;

    // Pay out of the pot the Race account custodies. The Race account is
    // owned by this program, so it can be debited directly; any account
    // may be credited, so the bettor's wallet needs no CPI either. The
    // pot bound is structural: the sum of all claimable payouts never
    // exceeds the distributable pot (`total_pot + jackpot_added`, both
    // of which the Race account physically holds after settlement).
    if payout > 0 {
        let race_info = ctx.accounts.race.to_account_info();
        let bettor_info = ctx.accounts.bettor.to_account_info();
        **race_info.try_borrow_mut_lamports()? = race_info
            .lamports()
            .checked_sub(payout)
            .ok_or(DeadHeatError::PotOverflow)?;
        **bettor_info.try_borrow_mut_lamports()? = bettor_info
            .lamports()
            .checked_add(payout)
            .ok_or(DeadHeatError::PotOverflow)?;
    }

    msg!(
        "Payout claimed: {} lamports to {} (horse {}, distributable pot {})",
        payout,
        ctx.accounts.bettor.key(),
        bet_horse,
        distributable_pot
    );
    Ok(())
}
