use anchor_lang::prelude::*;
use session_keys::{Session, SessionTokenV2};

use crate::{Bet, DeadHeatError, Race, RaceState, BET_SEED, RACE_SEED};

/// Apply a pre-opened, delegated bet into the race's tote. This is the
/// ER-side half of placing a bet: it runs while both the `Race` and the `Bet`
/// account live in the Ephemeral Rollup, moves the bet's custodied stake into
/// the race (pot) account, and adds it to `total_pot`.
///
/// Every writable account in this instruction is a delegated program PDA —
/// an ER transaction cannot write a bettor's (non-delegated) wallet, which is
/// why the stake was moved into the Bet account on the base layer by
/// `open_bet`.
///
/// Session keys: the `payer` signer is either the bettor themself or the
/// bettor's session signer presenting a valid session token (the
/// `#[session_auth_or]` check on the instruction entry point in lib.rs,
/// following the official session-keys example). Authorizing a session key
/// once therefore enables 1-tap bets in the ER: no wallet approval per bet.
/// The session can never move wallet funds — it can only apply a bet the
/// wallet already funded via `open_bet`.
#[derive(Accounts, Session)]
#[instruction(race_id: u64)]
pub struct ApplyBet<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the bettor who owns the bet. Only its key is used — for the
    /// Bet PDA's seeds and as the session token's authority.
    pub bettor: UncheckedAccount<'info>,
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
        constraint = bet.race == race.key() @ DeadHeatError::RaceNotOpen,
        constraint = bet.bettor == bettor.key() @ DeadHeatError::RaceNotOpen
    )]
    pub bet: Account<'info, Bet>,
    #[session(
        signer = payer,
        authority = bettor.key()
    )]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
}

pub fn handler(ctx: Context<ApplyBet>, _race_id: u64) -> Result<()> {
    require!(
        ctx.accounts.race.state == RaceState::Betting,
        DeadHeatError::RaceNotOpen
    );
    require!(!ctx.accounts.bet.applied, DeadHeatError::RaceNotOpen);

    let amount = ctx.accounts.bet.amount;

    // Move the stake from the Bet account (which custodied it) into the race
    // (pot) account. Both accounts are owned by this program, so their
    // lamports can be adjusted directly — no system-program CPI, and no
    // write to the bettor's wallet.
    let bet_info = ctx.accounts.bet.to_account_info();
    let race_info = ctx.accounts.race.to_account_info();
    **bet_info.try_borrow_mut_lamports()? = bet_info
        .lamports()
        .checked_sub(amount)
        .ok_or(DeadHeatError::PotOverflow)?;
    **race_info.try_borrow_mut_lamports()? = race_info
        .lamports()
        .checked_add(amount)
        .ok_or(DeadHeatError::PotOverflow)?;

    let race = &mut ctx.accounts.race;
    race.total_pot = race
        .total_pot
        .checked_add(amount)
        .ok_or(DeadHeatError::PotOverflow)?;
    race.bets_applied = race
        .bets_applied
        .checked_add(1)
        .ok_or(DeadHeatError::PotOverflow)?;

    let bet = &mut ctx.accounts.bet;
    bet.applied = true;

    msg!(
        "Bet applied in ER: {} lamports on horse {} (pot now {})",
        amount,
        bet.horse,
        race.total_pot
    );
    Ok(())
}
