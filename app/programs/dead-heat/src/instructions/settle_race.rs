use anchor_lang::prelude::*;

use crate::{Bet, DeadHeatError, Jackpot, Race, RaceState, JACKPOT_SEED, RACE_SEED};

/// Settle a race whose VRF seed has been revealed: transition
/// Locked → Settled and record the payout basis (`total_winning_stake`;
/// `total_pot` is already final) that `claim_payout` pays against.
///
/// Runs on the BASE layer after the race has been undelegated — claims
/// credit bettor wallets, which an ER transaction cannot write. The
/// caller passes EVERY applied Bet account of this race as remaining
/// accounts; the handler requires the count to equal the race's
/// `bets_applied` counter and validates each account (owned by this
/// program, deserializes as a `Bet`, belongs to this race, applied).
/// An omitted or foreign account therefore fails settlement outright
/// instead of silently understating the winning stake and overpaying
/// the winners who do claim.
///
/// GOLDEN JACKPOT (settlement v2): the singleton `Jackpot` account is
/// a required account (created once by `init_jackpot`). If the race
/// has winning bettors (total winning stake > 0), the jackpot's ENTIRE
/// balance moves into the race at settle time and is recorded as
/// `jackpot_added` — claims then pay out of `total_pot +
/// jackpot_added`, and the jackpot returns to zero. If NOBODY backed
/// the winner (winning stake == 0), there are no refunds: the race's
/// whole pot rolls INTO the jackpot, the race still settles, and
/// `claim_payout` against it rejects with `RolledOver`.
///
/// Permissionless by design: settlement is a pure function of on-chain
/// state (the revealed winner + the applied bets), so anyone — the
/// operator, a bettor, a crank-like keeper — may finalize a race.
#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct SettleRace<'info> {
    #[account(
        mut,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
    /// The Golden Jackpot singleton; see the handler doc above.
    #[account(
        mut,
        seeds = [JACKPOT_SEED],
        bump = jackpot.bump
    )]
    pub jackpot: Account<'info, Jackpot>,
    /// Pays the transaction fee; no authority over the race is implied.
    pub payer: Signer<'info>,
    // Remaining accounts: every applied `Bet` PDA of this race, in any
    // order. Validated one by one in the handler.
}

pub fn handler<'info>(ctx: Context<'info, SettleRace<'info>>) -> Result<()> {
    let race_key = ctx.accounts.race.key();
    {
        let race = &ctx.accounts.race;
        require!(
            race.state == RaceState::Locked,
            DeadHeatError::RaceNotLocked
        );
        require!(race.seed_revealed, DeadHeatError::SeedNotRevealed);
        require!(
            ctx.remaining_accounts.len() == race.bets_applied as usize,
            DeadHeatError::BetCountMismatch
        );
    }

    // Sum the applied stakes that backed the winning horse, validating
    // every account handed to us. A duplicate account would double-count
    // its stake; guard by rejecting any key seen twice.
    let winning_horse = ctx.accounts.race.winning_horse;
    let mut seen: Vec<Pubkey> = Vec::with_capacity(ctx.remaining_accounts.len());
    let mut total_winning_stake: u64 = 0;
    for account in ctx.remaining_accounts.iter() {
        require!(
            account.owner == &crate::ID,
            DeadHeatError::InvalidBetAccount
        );
        require!(
            !seen.contains(account.key),
            DeadHeatError::InvalidBetAccount
        );
        seen.push(*account.key);
        let bet = Bet::try_deserialize(&mut &account.data.borrow()[..])
            .map_err(|_| DeadHeatError::InvalidBetAccount)?;
        require!(bet.race == race_key, DeadHeatError::InvalidBetAccount);
        require!(bet.applied, DeadHeatError::InvalidBetAccount);
        if bet.horse == winning_horse {
            total_winning_stake = total_winning_stake
                .checked_add(bet.amount)
                .ok_or(DeadHeatError::PotOverflow)?;
        }
    }

    // Golden Jackpot exchange (settlement v2). Both accounts are owned
    // by this program, so the lamports move by direct adjustment — the
    // same mechanism `claim_payout` uses to pay bettors. The amounts
    // are structural: the jackpot only ever pays out its tracked
    // `amount` (its lamports above rent), and a rolled-over race only
    // ever contributes its `total_pot` (its lamports above rent), so
    // neither account can dip into its rent reserve.
    let total_pot = ctx.accounts.race.total_pot;
    let race = &mut ctx.accounts.race;
    race.total_winning_stake = total_winning_stake;
    if total_winning_stake > 0 {
        let jackpot_added = ctx.accounts.jackpot.amount;
        if jackpot_added > 0 {
            let jackpot_info = ctx.accounts.jackpot.to_account_info();
            let race_info = race.to_account_info();
            **jackpot_info.try_borrow_mut_lamports()? = jackpot_info
                .lamports()
                .checked_sub(jackpot_added)
                .ok_or(DeadHeatError::PotOverflow)?;
            **race_info.try_borrow_mut_lamports()? = race_info
                .lamports()
                .checked_add(jackpot_added)
                .ok_or(DeadHeatError::PotOverflow)?;
            ctx.accounts.jackpot.amount = 0;
        }
        race.jackpot_added = jackpot_added;
    } else {
        // Nobody backed the winner: the whole pot rolls into the
        // Golden Jackpot instead of being refunded.
        if total_pot > 0 {
            let race_info = race.to_account_info();
            let jackpot_info = ctx.accounts.jackpot.to_account_info();
            **race_info.try_borrow_mut_lamports()? = race_info
                .lamports()
                .checked_sub(total_pot)
                .ok_or(DeadHeatError::PotOverflow)?;
            **jackpot_info.try_borrow_mut_lamports()? = jackpot_info
                .lamports()
                .checked_add(total_pot)
                .ok_or(DeadHeatError::PotOverflow)?;
            ctx.accounts.jackpot.amount = ctx
                .accounts
                .jackpot
                .amount
                .checked_add(total_pot)
                .ok_or(DeadHeatError::PotOverflow)?;
        }
        race.jackpot_added = 0;
    }
    race.state = RaceState::Settled;

    msg!(
        "Race settled: pot {}, winning stake {} on horse {}, jackpot added {}",
        race.total_pot,
        total_winning_stake,
        winning_horse,
        race.jackpot_added
    );
    Ok(())
}
