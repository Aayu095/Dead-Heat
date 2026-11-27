use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::commit;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

use crate::{Race, RACE_SEED};

/// Accounts for committing / undelegating a race that currently lives in
/// an Ephemeral Rollup. The `#[commit]` macro injects the magic-program
/// and magic-context accounts. Shared by `commit_race` and
/// `undelegate_race`, mirroring the counter example's `IncrementAndCommit`.
#[commit]
#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct CommitRace<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
}

pub fn handler<'a>(ctx: Context<'a, CommitRace<'a>>, _race_id: u64) -> Result<()> {
    // Commit the race plus any additional delegated accounts the caller
    // passes as remaining accounts (e.g. the Bet PDAs applied in this race),
    // so their ER state lands on the base layer together with the race.
    let mut accounts = vec![ctx.accounts.race.to_account_info()];
    accounts.extend(ctx.remaining_accounts.iter().cloned());
    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit(&accounts)
    .build_and_invoke()?;
    Ok(())
}
