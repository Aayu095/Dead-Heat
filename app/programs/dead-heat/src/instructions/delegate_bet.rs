use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::cpi::DelegateConfig;

use crate::BET_SEED;

/// Delegate a `Bet` PDA to an Ephemeral Rollup, mirroring `DelegateRace` (and
/// the official binary-prediction example's `DelegateBet`). The `#[delegate]`
/// macro injects the buffer / delegation-record / delegation-metadata /
/// owner-program / delegation-program / system-program accounts around `bet`.
/// `race` and `bettor` are passed so the handler can reconstruct the Bet
/// PDA's seeds.
#[delegate]
#[derive(Accounts)]
pub struct DelegateBet<'info> {
    pub payer: Signer<'info>,
    /// CHECK: the race the bet belongs to (only its key is used, for seeds).
    pub race: UncheckedAccount<'info>,
    /// CHECK: the bettor who owns the bet (only its key is used, for seeds).
    pub bettor: UncheckedAccount<'info>,
    /// CHECK: the bet PDA to delegate.
    #[account(mut, del)]
    pub bet: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<DelegateBet>) -> Result<()> {
    let race_key = ctx.accounts.race.key();
    let bettor_key = ctx.accounts.bettor.key();
    ctx.accounts.delegate_bet(
        &ctx.accounts.payer,
        &[BET_SEED, race_key.as_ref(), bettor_key.as_ref()],
        DelegateConfig {
            // Optionally set a specific validator from the first remaining account
            validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
            ..Default::default()
        },
    )?;
    Ok(())
}
