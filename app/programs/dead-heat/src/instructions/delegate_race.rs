use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::cpi::DelegateConfig;

use crate::RACE_SEED;

/// Delegate the race PDA to an Ephemeral Rollup, following the official
/// counter example's `DelegateInput`. The `#[delegate]` macro injects the
/// buffer / delegation-record / delegation-metadata / owner-program /
/// delegation-program / system-program accounts around `pda`.
#[delegate]
#[derive(Accounts)]
pub struct DelegateRace<'info> {
    pub payer: Signer<'info>,
    /// CHECK: the race PDA to delegate (ownership is transferred to the
    /// delegation program; the account address is derived from the seeds
    /// passed to `delegate_pda` in the handler).
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<DelegateRace>, race_id: u64) -> Result<()> {
    let race_id_bytes = race_id.to_le_bytes();
    ctx.accounts.delegate_pda(
        &ctx.accounts.payer,
        &[RACE_SEED, &race_id_bytes],
        DelegateConfig {
            // Optionally set a specific validator from the first remaining account
            validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
            ..Default::default()
        },
    )?;
    Ok(())
}
