use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

use super::commit_race::CommitRace;

pub fn handler<'a>(ctx: Context<'a, CommitRace<'a>>, _race_id: u64) -> Result<()> {
    // Undelegate the race plus any additional delegated accounts passed as
    // remaining accounts (e.g. this race's Bet PDAs).
    let mut accounts = vec![ctx.accounts.race.to_account_info()];
    accounts.extend(ctx.remaining_accounts.iter().cloned());
    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&accounts)
    .build_and_invoke()?;
    Ok(())
}
