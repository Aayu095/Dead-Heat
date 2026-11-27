use anchor_lang::prelude::*;

use crate::{Jackpot, JACKPOT_SEED};

/// Create the singleton Golden Jackpot account (PDA seeds:
/// [JACKPOT_SEED]). One-time, operator-only setup: the instruction
/// must be signed by the operator wallet that pays for the account —
/// the same authority pattern as `initialize_race` (this program has
/// no separate admin key; race creation is likewise an authority-
/// signed action). Because the seeds are constant, the account can
/// only ever be created once; a second call fails on the existing
/// account. `settle_race` requires this account to exist, so it is
/// part of the deploy checklist, before the first settlement.
#[derive(Accounts)]
pub struct InitJackpot<'info> {
    #[account(
        init,
        payer = authority,
        space = 8 + Jackpot::INIT_SPACE,
        seeds = [JACKPOT_SEED],
        bump
    )]
    pub jackpot: Account<'info, Jackpot>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<InitJackpot>) -> Result<()> {
    let jackpot = &mut ctx.accounts.jackpot;
    jackpot.amount = 0;
    jackpot.bump = ctx.bumps.jackpot;
    msg!("Golden Jackpot initialized (balance 0)");
    Ok(())
}
